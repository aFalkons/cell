// cellctl: le cose del Mac che non hanno un comando da terminale, per l'hub (hub/macctl.ts). Nessun permesso:
// niente Accessibilità, niente microfono o registrazione dello schermo.
//
//   cellctl dock mission|expose|desktop|launchpad   Mission Control, App Exposé, Mostra scrivania, Launchpad
//   cellctl privacy                                  {"mic":[bundle id…],"camera":[nome…]} chi usa mic e camera ora
//   cellctl lock                                     blocca lo schermo subito
//   cellctl brightness [0..1]                        luminosità dello schermo integrato (senza valore: la legge)
//   cellctl clip-watch                               appunti del Mac: una riga JSON per ogni copia; da stdin
//                                                    {"op":"write","text":…} scrive negli appunti (per l'hub)
//
// Le API della Dock, del blocco e della luminosità sono private (le usano la Dock e le Impostazioni): si cercano a
// runtime e, se una versione di macOS le toglie, il comando esce con 2 e un messaggio invece di andare in crash.
import AppKit
import CoreAudio
import CoreGraphics
import CoreMediaIO
import Foundation

func fail(_ msg: String, _ code: Int32 = 2) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(code)
}

func symbol(_ name: String, in path: String? = nil) -> UnsafeMutableRawPointer? {
    if let path, let h = dlopen(path, RTLD_LAZY), let s = dlsym(h, name) { return s }
    return dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) // RTLD_DEFAULT
}

// ------------------------------------------------------------------ Dock

func dock(_ what: String) {
    let names = [
        "mission": "com.apple.expose.awake",
        "expose": "com.apple.expose.front.awake",
        "desktop": "com.apple.showdesktop.awake",
        "launchpad": "com.apple.launchpad.toggle",
    ]
    guard let name = names[what] else { fail("dock: usa mission, expose, desktop o launchpad", 1) }
    typealias Send = @convention(c) (CFString, UnsafeMutableRawPointer?) -> Void
    guard let p = symbol("CoreDockSendNotification", in: "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices") else {
        fail("questa versione di macOS non ha CoreDockSendNotification")
    }
    unsafeBitCast(p, to: Send.self)(name as CFString, nil)
}

// ------------------------------------------------------------------ microfono e camera in uso

func audioGet<T>(_ obj: AudioObjectID, _ sel: UInt32, _ value: inout T) -> Bool {
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<T>.size)
    return AudioObjectGetPropertyData(obj, &addr, 0, nil, &size, &value) == noErr
}

/** Le app che stanno registrando dal microfono (macOS 14.2+: oggetti processo di CoreAudio, come il pallino arancio). */
func micUsers() -> [String] {
    var addr = AudioObjectPropertyAddress(mSelector: 0x7072_7323 /* 'prs#' */, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else { return [] }
    var out: [String] = []
    for id in ids {
        var running: UInt32 = 0
        guard audioGet(id, 0x7069_7269 /* 'piri' */, &running), running != 0 else { continue }
        var bundle: Unmanaged<CFString>?
        if audioGet(id, 0x7062_6964 /* 'pbid' */, &bundle), let b = bundle?.takeRetainedValue() as String?, !b.isEmpty {
            out.append(b)
        } else {
            out.append("?")
        }
    }
    return Array(Set(out)).sorted()
}

func cmioGet<T>(_ obj: CMIOObjectID, _ sel: Int, _ value: inout T) -> Bool {
    var addr = CMIOObjectPropertyAddress(mSelector: CMIOObjectPropertySelector(sel), mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal), mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    var used: UInt32 = 0
    return CMIOObjectGetPropertyData(obj, &addr, 0, nil, UInt32(MemoryLayout<T>.size), &used, &value) == noErr
}

/** Le videocamere accese adesso (macOS non dice da chi: si dà il nome della camera, come il pallino verde). */
func cameraUsers() -> [String] {
    var addr = CMIOObjectPropertyAddress(mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyDevices), mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal), mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    var size: UInt32 = 0
    guard CMIOObjectGetPropertyDataSize(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [CMIOObjectID](repeating: 0, count: Int(size) / MemoryLayout<CMIOObjectID>.size)
    var used: UInt32 = 0
    guard CMIOObjectGetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, size, &used, &ids) == noErr else { return [] }
    var out: [String] = []
    for id in ids {
        var running: UInt32 = 0
        guard cmioGet(id, kCMIODevicePropertyDeviceIsRunningSomewhere, &running), running != 0 else { continue }
        var name: Unmanaged<CFString>?
        out.append(cmioGet(id, kCMIOObjectPropertyName, &name) ? (name?.takeRetainedValue() as String? ?? "Videocamera") : "Videocamera")
    }
    return out
}

func privacy() {
    let o: [String: Any] = ["mic": micUsers(), "camera": cameraUsers()]
    let data = try! JSONSerialization.data(withJSONObject: o)
    FileHandle.standardOutput.write(data)
}

// ------------------------------------------------------------------ blocco schermo e luminosità

func lock() {
    typealias Lock = @convention(c) () -> Int32
    guard let p = symbol("SACLockScreenImmediate", in: "/System/Library/PrivateFrameworks/login.framework/Versions/Current/login") else {
        fail("questa versione di macOS non ha SACLockScreenImmediate")
    }
    _ = unsafeBitCast(p, to: Lock.self)()
}

func brightness(_ value: String?) {
    let path = "/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices"
    typealias Get = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    typealias Set = @convention(c) (CGDirectDisplayID, Float) -> Int32
    let display = CGMainDisplayID()
    if let value {
        guard let v = Float(value), v >= 0, v <= 1 else { fail("brightness: un numero fra 0 e 1", 1) }
        guard let p = symbol("DisplayServicesSetBrightness", in: path) else { fail("luminosità non disponibile") }
        if unsafeBitCast(p, to: Set.self)(display, v) != 0 { fail("questo schermo non si regola da qui") }
    }
    guard let g = symbol("DisplayServicesGetBrightness", in: path) else { fail("luminosità non disponibile") }
    var b: Float = 0
    if unsafeBitCast(g, to: Get.self)(display, &b) != 0 { fail("questo schermo non dice la sua luminosità") }
    print(String(format: "%.3f", b))
}

// ------------------------------------------------------------------ appunti (hub/clipboard.ts)

/** Tipi con cui password manager e app "riservate" segnano ciò che copiano (convenzione nspasteboard.org e simili). */
let withheld: Set<String> = [
    "org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType",
    "com.agilebits.onepassword", "de.petermaurer.TransientPasteboardType", "com.typeit4me.clipping",
    "Pasteboard generator type", "net.antelle.keeweb",
]

func emit(_ o: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: o) else { return }
    FileHandle.standardOutput.write(d + Data([10]))
}

/**
 * Ogni 400 ms guarda il contatore degli appunti. Quando cambia aspetta un giro (un password manager scrive prima il
 * testo e subito dopo il segno "nascosto": leggere subito vorrebbe dire prenderlo senza il segno), poi controlla i
 * segni, legge, ricontrolla e manda la riga. Ciò che c'è già all'avvio non parte.
 */
func clipWatch() {
    let pb = NSPasteboard.general
    var last = pb.changeCount
    var settling = false
    var written = -1 // il contatore dopo una nostra scrittura: quella copia è un'eco, non si rimanda
    func marked() -> Bool { (pb.types ?? []).contains { withheld.contains($0.rawValue) } }
    if #available(macOS 15.4, *) {
        // 0 predefinito, 1 chiedi, 2 consenti sempre, 3 nega: l'hub lo dice sulla Plancia
        emit(["ev": "access", "behavior": pb.accessBehavior.rawValue])
    }
    Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { _ in
        autoreleasepool {
            let c = pb.changeCount
            if c != last {
                last = c
                settling = true
                return
            }
            guard settling else { return }
            settling = false
            if c == written { return }
            if marked() { return emit(["ev": "skip", "count": c, "why": "marked"]) }
            guard let s = pb.string(forType: .string) else { return emit(["ev": "skip", "count": c, "why": "notext"]) }
            guard pb.changeCount == c, !marked() else { return }
            if s.utf8.count > 65536 { return emit(["ev": "skip", "count": c, "why": "large"]) }
            emit(["ev": "copy", "count": c, "text": s])
        }
    }
    // stdin: le scritture chieste dall'hub (una riga JSON l'una); stdin chiuso = l'hub è andato, si esce
    Thread {
        while let line = readLine(strippingNewline: true) {
            guard let d = line.data(using: .utf8),
                  let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  o["op"] as? String == "write", let text = o["text"] as? String else { continue }
            let concealed = o["concealed"] as? Bool ?? false
            DispatchQueue.main.async {
                pb.clearContents()
                pb.setString(text, forType: .string)
                if concealed { pb.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")) }
                written = pb.changeCount
                last = written
                emit(["ev": "written", "count": written])
            }
        }
        exit(0)
    }.start()
    RunLoop.main.run()
}

// ------------------------------------------------------------------ main

let args = CommandLine.arguments.dropFirst()
switch args.first {
case "dock": dock(args.dropFirst().first ?? "")
case "privacy": privacy()
case "lock": lock()
case "brightness": brightness(args.dropFirst().first)
case "clip-watch": clipWatch()
default: fail("uso: cellctl dock|privacy|lock|brightness|clip-watch", 1)
}
