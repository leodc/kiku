import Foundation

// Run the same queues as the helper without requiring Apple models or a microphone.
private func check(_ passed: Bool, line: Int = #line) {
    if !passed {
        print("ProcessingTests.swift check failed on line " + String(line))
        exit(1)
    }
}

private func pauses() {
    var detector = PauseDetector()
    func consume(_ sample: Int16, frames: Int = 1_600) -> Bool {
        let samples = Array(repeating: sample, count: frames)
        return samples.withUnsafeBufferPointer { detector.consume($0) }
    }
    for _ in 0..<12 { check(!consume(0)) }
    check(!consume(33))
    for _ in 0..<7 { check(!consume(32)) }
    check(!consume(.min)) // Restart the quiet period, including at -32768.
    for _ in 0..<7 { check(!consume(-32)) }
    check(!consume(0, frames: 1_599))
    check(consume(0, frames: 1))
    for _ in 0..<12 { check(!consume(0)) }
    check(!consume(-33))
    for _ in 0..<3 { check(!consume(0, frames: 3_200)) }
    check(consume(0, frames: 3_200))
}

private func slowSpeech() async {
    let (receipts, record) = AsyncStream.makeStream(of: Int.self)
    var input = SpeechInput<Int> { record.yield($0) }
    for value in 1...24 { check(input.append(value)) }
    check(!input.append(25))
    record.yield(0) // The simulated analyzer has not pulled anything yet.
    input.finish()
    var received: [Int] = []
    for await value in input.audio { received.append(value) }
    check(received == Array(1...24))
    record.finish()
    var confirmed: [Int] = []
    for await frame in receipts { confirmed.append(frame) }
    check(confirmed == Array(0...24))
}

private func delayedTranslation(cancel: Bool) async {
    let captions = Captions()
    let (waiting, started) = AsyncStream.makeStream(of: CheckedContinuation<Void, Never>.self)
    let display = Task {
        var output: [[String: String]] = []
        await captions.display(translate: { text in
            if text == "1" {
                // The fake translator can return a late result even after cancellation.
                await withCheckedContinuation { started.yield($0) }
            }
            return "translated " + text
        }, send: { output.append($0) })
        return output
    }
    check(await captions.append(" 1 ", isFinal: true))
    var progress = waiting.makeAsyncIterator()
    guard let resume = await progress.next() else { return check(false) }
    for _ in 0..<32 { check(await captions.append("superseded", isFinal: false)) }
    for index in 2...8 { check(await captions.append(String(index), isFinal: true)) }
    check(await captions.append("old preview", isFinal: false))
    check(await captions.append("new preview", isFinal: false))
    await captions.finish()
    if cancel { display.cancel() }
    resume.resume()
    let output = await display.value
    var expected = (1...8).map { ["type": "final", "text": String($0), "translation": "translated " + String($0)] }
    expected.append(["type": "partial", "text": "new preview"])
    check(output == (cancel ? [] : expected))
}

private func captionOverload() async {
    let captions = Captions()
    for index in 1...8 { check(await captions.append(String(index), isFinal: true)) }
    check(await captions.append("9", isFinal: true) == false)
    await captions.finish()
    var output: [String] = []
    await captions.display(translate: { $0 }, send: { output.append($0["text"]!) })
    check(output == (1...8).map(String.init))
}

@main
enum ProcessingTests {
    static func main() async {
        switch CommandLine.arguments.last {
        case "pauses": pauses()
        case "audio": await slowSpeech()
        case "order": await delayedTranslation(cancel: false)
        case "cancel": await delayedTranslation(cancel: true)
        case "overload": await captionOverload()
        default: exit(1)
        }
    }
}
