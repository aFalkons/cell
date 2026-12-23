// cellvoice: orecchie e bocca della conversazione a voce (hub/voice.ts).
//
//   cellvoice listen [it-IT]   trascrive mentre parli, con il riconoscimento vocale di Apple (SpeechTranscriber, macOS 26)
//   cellvoice speak  [voce]    legge le frasi con una voce del Mac e restituisce l'audio
//   cellvoice voices           le voci italiane installate, la migliore per prima
//
// listen, su stdin, legge pacchetti: 1 byte di tipo, 4 byte di lunghezza (little endian), il contenuto.
//   "a"  audio PCM 16 bit mono a 16 kHz          "f"  hai finito di parlare: chiudi subito il testo provvisorio
//   "c"  parole da riconoscere meglio (JSON: ["Ghostex", "nome di un progetto", ...])
// e su stdout scrive una riga JSON per evento: {"t":"ready"}, {"t":"partial"|"final","text":…,"start":s,"end":s}, {"t":"error","error":…}.
//
// speak legge su stdin una riga JSON per frase, {"id":1,"text":"…"}, e su stdout scrive pacchetti:
//   "p" + id (4 byte) + lunghezza (4 byte) + PCM 16 bit mono a 24 kHz, e alla fine della frase "e" + id + 0.
import AVFAudio
import CoreMedia
import Foundation
import Speech

let out = FileHandle.standardOutput
let outLock = NSLock()

func line(_ obj: [String: Any]) {
  guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
  outLock.lock()
  out.write(d + Data([0x0A]))
  outLock.unlock()
}

func frame(_ type: UInt8, _ id: UInt32, _ payload: Data) {
  var h = Data([type])
  withUnsafeBytes(of: id.littleEndian) { h.append(contentsOf: $0) }
  withUnsafeBytes(of: UInt32(payload.count).littleEndian) { h.append(contentsOf: $0) }
  outLock.lock()
  out.write(h + payload)
  outLock.unlock()
}

/// Legge esattamente n byte da stdin (nil a fine input).
func readExactly(_ n: Int) -> Data? {
  var buf = Data()
  while buf.count < n {
    let chunk = FileHandle.standardInput.readData(ofLength: n - buf.count)
    if chunk.isEmpty { return nil }
    buf.append(chunk)
  }
  return buf
}

let pcm16k = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
let pcm24k = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!

/// Converte un buffer in un altro formato (frequenza e tipo di campione).
func convert(_ buffer: AVAudioPCMBuffer, to format: AVAudioFormat, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
  let ratio = format.sampleRate / buffer.format.sampleRate
  let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 64)
  guard let outBuf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
  var fed = false
  var err: NSError?
  let status = converter.convert(to: outBuf, error: &err) { _, st in
    if fed {
      st.pointee = .noDataNow
      return nil
    }
    fed = true
    st.pointee = .haveData
    return buffer
  }
  return status == .error ? nil : outBuf
}

// ------------------------------------------------------------------ listen

final class Feeder: @unchecked Sendable {
  let cont: AsyncStream<AnalyzerInput>.Continuation
  let target: AVAudioFormat
  let converter: AVAudioConverter?
  init(cont: AsyncStream<AnalyzerInput>.Continuation, target: AVAudioFormat) {
    self.cont = cont
    self.target = target
    converter = target == pcm16k ? nil : AVAudioConverter(from: pcm16k, to: target)
  }
  func feed(_ data: Data) {
    let frames = AVAudioFrameCount(data.count / 2)
    guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: pcm16k, frameCapacity: frames) else { return }
    buf.frameLength = frames
    data.withUnsafeBytes { raw in
      _ = memcpy(buf.int16ChannelData![0], raw.baseAddress!, Int(frames) * 2)
    }
    if let c = converter {
      if let b = convert(buf, to: target, with: c) { cont.yield(AnalyzerInput(buffer: b)) }
    } else {
      cont.yield(AnalyzerInput(buffer: buf))
    }
  }
}

func listen(_ localeId: String) async {
  let locale = Locale(identifier: localeId)
  let transcriber = SpeechTranscriber(
    locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
  do {
    guard await SpeechTranscriber.supportedLocales.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }) else {
      line(["t": "error", "error": "il riconoscimento vocale del Mac non conosce \(localeId)"])
      exit(3)
    }
    if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      line(["t": "installing"])
      try await req.downloadAndInstall()
    }
    let analyzer = SpeechAnalyzer(modules: [transcriber], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
      line(["t": "error", "error": "nessun formato audio compatibile"])
      exit(3)
    }
    try await analyzer.prepareToAnalyze(in: format)
    let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
    let feeder = Feeder(cont: cont, target: format)
    try await analyzer.start(inputSequence: stream)

    let results = Task {
      do {
        for try await r in transcriber.results {
          line([
            "t": r.isFinal ? "final" : "partial", "text": String(r.text.characters),
            "start": r.range.start.seconds.isFinite ? r.range.start.seconds : 0,
            "end": r.range.end.seconds.isFinite ? r.range.end.seconds : 0,
          ])
        }
      } catch {
        line(["t": "error", "error": "\(error)"])
      }
    }
    line(["t": "ready", "rate": format.sampleRate])

    // stdin su un thread suo: le letture bloccano
    let done = AsyncStream<Void>.makeStream()
    Thread {
      while let head = readExactly(5) {
        let type = head[0]
        let len = Int(head[1]) | Int(head[2]) << 8 | Int(head[3]) << 16 | Int(head[4]) << 24
        guard let body = len > 0 ? readExactly(len) : Data() else { break }
        switch type {
        case UInt8(ascii: "a"): feeder.feed(body)
        case UInt8(ascii: "f"): Task { try? await analyzer.finalize(through: nil) }
        case UInt8(ascii: "c"):
          if let words = try? JSONSerialization.jsonObject(with: body) as? [String] {
            Task {
              let ctx = AnalysisContext()
              ctx.contextualStrings[.general] = words
              try? await analyzer.setContext(ctx)
            }
          }
        default: break
        }
      }
      done.continuation.finish()
    }.start()
    for await _ in done.stream {}
    cont.finish()
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    _ = await results.result
  } catch {
    line(["t": "error", "error": "\(error)"])
    exit(1)
  }
}

// ------------------------------------------------------------------ speak

func italianVoices() -> [AVSpeechSynthesisVoice] {
  AVSpeechSynthesisVoice.speechVoices()
    .filter { $0.language.hasPrefix("it") && !$0.voiceTraits.contains(.isNoveltyVoice) }
    .sorted { $0.quality.rawValue > $1.quality.rawValue }
}

final class Speaker: @unchecked Sendable {
  let synth = AVSpeechSynthesizer()
  let voice: AVSpeechSynthesisVoice?
  var converter: AVAudioConverter?
  init(voice: AVSpeechSynthesisVoice?) { self.voice = voice }

  func say(_ id: UInt32, _ text: String) async {
    let u = AVSpeechUtterance(string: text)
    u.voice = voice
    u.prefersAssistiveTechnologySettings = false
    await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in
      var finished = false
      synth.write(u) { buffer in
        guard !finished else { return }
        guard let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0 else {
          finished = true
          frame(UInt8(ascii: "e"), id, Data())
          k.resume()
          return
        }
        if self.converter == nil || self.converter!.inputFormat != pcm.format {
          self.converter = AVAudioConverter(from: pcm.format, to: pcm24k)
        }
        guard let c = self.converter, let b = convert(pcm, to: pcm24k, with: c), b.frameLength > 0 else { return }
        frame(UInt8(ascii: "p"), id, Data(bytes: b.int16ChannelData![0], count: Int(b.frameLength) * 2))
      }
    }
  }
}

func speak(_ name: String?) async {
  let all = italianVoices()
  let voice = name.flatMap { n in all.first { $0.name.lowercased() == n.lowercased() || $0.identifier == n } } ?? all.first
  let speaker = Speaker(voice: voice)
  line(["t": "ready", "voice": voice?.name ?? "predefinita"])
  while let l = readLine(strippingNewline: true) {
    guard let d = l.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
      let id = obj["id"] as? Int, let text = obj["text"] as? String
    else { continue }
    await speaker.say(UInt32(truncatingIfNeeded: id), text)
  }
}

// ------------------------------------------------------------------ main

@main
struct CellVoice {
  static func main() async {
    let args = CommandLine.arguments
    switch args.count > 1 ? args[1] : "" {
    case "listen": await listen(args.count > 2 ? args[2] : "it-IT")
    case "speak":
      setvbuf(stdout, nil, _IONBF, 0)
      await speak(args.count > 2 ? args[2] : nil)
    case "voices":
      for v in italianVoices() { print("\(v.name)\t\(v.quality.rawValue)\t\(v.identifier)") }
    default:
      FileHandle.standardError.write("uso: cellvoice listen [it-IT] | speak [voce] | voices\n".data(using: .utf8)!)
      exit(2)
    }
  }
}
