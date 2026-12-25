import AVFAudio
import Foundation
import Speech
import Translation

// While Translation is busy, keep all finished phrases and only the newest preview.
// One final may otherwise sit behind dozens of edits to a single phrase.
private actor Captions {
    private var pending: [SpeechTranscriber.Result] = []

    func append(_ result: SpeechTranscriber.Result) {
        if pending.last?.isFinal == false { pending.removeLast() }
        guard pending.count < 8 else { Messaging.fail(.overload) }
        pending.append(result)
    }

    func next() -> SpeechTranscriber.Result? {
        pending.isEmpty ? nil : pending.removeFirst()
    }
}

@main
enum Kiku {
    private static let audioProtocol = "ack-v1"

    static func main() async {
        var messages = Messaging.read().makeAsyncIterator()
        let languages = ["ja", "en", "es"]
        guard let job = await messages.next(),
              let source = job["input"], languages.contains(source),
              let target = job["target"], languages.contains(target)
        else { Messaging.fail(.protocol) }

        switch job["type"] {
        case "translate":
            guard job.count == 4, let text = job["text"], text.utf16.count <= 2_000,
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { Messaging.fail(.protocol) }
            let session = await translator(from: source, to: target)
            await finish(text, using: session)
        case "start":
            // An older panel cannot parse acknowledgements. Enable them only
            // for a matching protocol requested during the preflight.
            let acknowledge = job["audioProtocol"] == audioProtocol
            guard job.count == (acknowledge ? 4 : 3), source != "es", target != "ja"
            else { Messaging.fail(.protocol) }
            let session = await translator(from: source, to: target)
            do {
                try await listen(source: source, session: session, acknowledge: acknowledge, messages: &messages)
            } catch {
                Messaging.fail(.speech)
            }
        default:
            Messaging.fail(.protocol)
        }
        _exit(0)
    }

    // Only a same-language caption can omit a translation model.
    private static func translator(from input: String, to output: String) async -> TranslationSession? {
        if input == output { return nil }
        let source = Locale.Language(identifier: input)
        let target = Locale.Language(identifier: output)
        let availability = LanguageAvailability(preferredStrategy: .highFidelity)
        guard await availability.status(from: source, to: target) == .installed
        else { Messaging.fail(.translation) }
        let session = TranslationSession(installedSource: source, target: target, preferredStrategy: .highFidelity)
        guard !session.canRequestDownloads, await session.isReady else { Messaging.fail(.translation) }
        return session
    }

    private static func finish(_ text: String, using session: TranslationSession?) async {
        var translation = text
        if let session {
            guard let result = try? await session.translate(text),
                  !result.targetText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { Messaging.fail(.translation) }
            translation = result.targetText
        }
        Messaging.send(["type": "final", "text": text, "translation": translation])
    }

    private static func listen(source: String, session: sending TranslationSession?, acknowledge: Bool,
                               messages: inout AsyncStream<Message>.Iterator) async throws {
        let requested = Locale(identifier: source == "ja" ? "ja-JP" : "en-US")
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requested),
              await SpeechTranscriber.installedLocales.contains(locale)
        else { Messaging.fail(.speech) }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        guard let format = await transcriber.availableCompatibleAudioFormats.first(where: {
            $0.channelCount == 1 && $0.sampleRate == 16_000 && $0.commonFormat == .pcmFormatInt16
        }) else { Messaging.fail(.speech) }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)

        // Bound both sides of the analyzer. Never skip audio or a final transcript on overload.
        var input = SpeechInput<AnalyzerInput> { frame in
            if acknowledge { Messaging.send(["type": "ack", "frame": String(frame)]) }
        }
        let captions = Captions()
        let (updates, notify) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
        Task {
            do {
                for try await result in transcriber.results {
                    await captions.append(result)
                    notify.yield()
                }
                notify.finish()
            } catch {
                Messaging.fail(.speech)
            }
        }
        let display = Task {
            for await _ in updates {
                while let result = await captions.next() {
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if text.isEmpty { continue }
                    if result.isFinal {
                        await finish(text, using: session)
                    } else {
                        Messaging.send(["type": "partial", "text": text])
                    }
                }
            }
        }

        try await analyzer.start(inputSequence: input.audio)
        // Finalization may wait for more audio, so never block the task feeding the analyzer.
        let (pauses, pause) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
        Task {
            for await _ in pauses { try? await analyzer.finalize(through: nil) }
        }
        Messaging.send(acknowledge ? ["type": "ready", "audioProtocol": audioProtocol] : ["type": "ready"])
        var remainingQuietFrames = 0
        while let message = await messages.next() {
            if message == ["type": "end"] { break }
            guard message.count == 2, message["type"] == "audio", let encoded = message["pcm"],
                  let data = Data(base64Encoded: encoded), (2...6_400).contains(data.count),
                  data.count.isMultiple(of: 2) else { Messaging.fail(.protocol) }
            let frames = AVAudioFrameCount(data.count / 2)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
                  let samples = buffer.int16ChannelData?[0] else { Messaging.fail(.internal) }
            buffer.frameLength = frames
            data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
            // Ask Speech to settle a phrase after 800 ms below roughly -60 dBFS.
            // For continuous speech or background noise, let Speech decide the boundaries.
            let audible = UnsafeBufferPointer(start: samples, count: Int(frames)).contains { $0.magnitude > 32 }
            guard input.append(AnalyzerInput(buffer: buffer)) else { Messaging.fail(.overload) }
            if audible {
                remainingQuietFrames = 12_800
            } else if remainingQuietFrames > 0 {
                remainingQuietFrames -= Int(frames)
                if remainingQuietFrames <= 0 { pause.yield() }
            }
        }
        pause.finish()
        input.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        await display.value
    }
}
