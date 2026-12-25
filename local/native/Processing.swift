import Foundation

// The analyzer pulls one frame at a time. Acknowledging on pull bounds
// outstanding work all the way from the panel through the input queue.
struct SpeechInput<Element: Sendable> {
    private let queue: AsyncStream<(Int, Element)>.Continuation
    private var frame = 0
    let audio: AsyncMapSequence<AsyncStream<(Int, Element)>, Element>

    init(onConsume: @escaping @Sendable (Int) -> Void) {
        let (stream, queue) = AsyncStream.makeStream(of: (Int, Element).self, bufferingPolicy: .bufferingOldest(24))
        self.queue = queue
        audio = stream.map { index, value in
            onConsume(index)
            return value
        }
    }

    mutating func append(_ value: Element) -> Bool {
        frame += 1
        guard case .enqueued = queue.yield((frame, value)) else { return false }
        return true
    }

    func finish() {
        queue.finish()
    }
}

// Ask Speech to settle a phrase once after 800 ms below roughly -60 dBFS.
// Continuous speech and background noise leave the boundaries up to Speech.
struct PauseDetector {
    private var remainingQuietFrames = 0

    mutating func consume(_ samples: UnsafeBufferPointer<Int16>) -> Bool {
        if samples.contains(where: { $0.magnitude > 32 }) {
            remainingQuietFrames = 12_800
            return false
        }
        guard remainingQuietFrames > 0 else { return false }
        remainingQuietFrames -= samples.count
        return remainingQuietFrames <= 0
    }
}

// Keep all completed phrases and only the latest edit to an unfinished one.
// Translating outside the actor lets Speech queue new results while we wait.
actor Captions {
    private var pending: [(text: String, isFinal: Bool)] = []
    private let (updates, notify) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))

    func append(_ text: String, isFinal: Bool) -> Bool {
        if pending.last?.isFinal == false { pending.removeLast() }
        guard pending.count < 8 else { return false }
        pending.append((text, isFinal))
        notify.yield()
        return true
    }

    func finish() {
        notify.finish()
    }

    private func next() -> (text: String, isFinal: Bool)? {
        pending.isEmpty ? nil : pending.removeFirst()
    }

    nonisolated func display(translate: (String) async -> String, send: ([String: String]) -> Void) async {
        for await _ in updates {
            while let result = await next() {
                if Task.isCancelled { return }
                let text = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if text.isEmpty { continue }
                if result.isFinal {
                    let translation = await translate(text)
                    if Task.isCancelled { return }
                    send(["type": "final", "text": text, "translation": translation])
                } else {
                    send(["type": "partial", "text": text])
                }
            }
        }
    }
}
