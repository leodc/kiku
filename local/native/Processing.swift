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
