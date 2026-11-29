// SystemPulse — a tiny menu bar system monitor for Apple Silicon Macs.
// Build: ./build.sh
import AppKit
import SwiftUI
import IOKit
import ServiceManagement
import Darwin
import Combine

// MARK: - Private IOHID API (temperature sensors on Apple Silicon)

private typealias HIDClient = OpaquePointer
@_silgen_name("IOHIDEventSystemClientCreate") private func hidCreate(_ a: CFAllocator?) -> HIDClient
@_silgen_name("IOHIDEventSystemClientSetMatching") private func hidSetMatching(_ c: HIDClient, _ m: CFDictionary) -> Int32
@_silgen_name("IOHIDEventSystemClientCopyServices") private func hidServices(_ c: HIDClient) -> CFArray?
@_silgen_name("IOHIDServiceClientCopyProperty") private func hidProp(_ s: OpaquePointer, _ k: CFString) -> CFTypeRef?
@_silgen_name("IOHIDServiceClientCopyEvent") private func hidEvent(_ s: OpaquePointer, _ t: Int64, _ o: Int32, _ ts: Int64) -> CFTypeRef?
@_silgen_name("IOHIDEventGetFloatValue") private func hidFloat(_ e: CFTypeRef, _ f: Int32) -> Double

private final class TempReader {
    private let client = hidCreate(kCFAllocatorDefault)
    private var services: [(name: String, ref: AnyObject)] = []

    init() {
        _ = hidSetMatching(client, ["PrimaryUsagePage": 0xff00, "PrimaryUsage": 5] as CFDictionary)
        if let arr = hidServices(client) as? [AnyObject] {
            for s in arr {
                let p = OpaquePointer(Unmanaged.passUnretained(s).toOpaque())
                let name = hidProp(p, "Product" as CFString) as? String ?? ""
                services.append((name, s))
            }
        }
    }

    /// Returns sensor name -> list of readings (°C). Invalid readings are dropped.
    func read() -> [String: [Double]] {
        var out: [String: [Double]] = [:]
        for s in services {
            let p = OpaquePointer(Unmanaged.passUnretained(s.ref).toOpaque())
            guard let e = hidEvent(p, 15, 0, 0) else { continue }   // 15 = temperature event
            let v = hidFloat(e, 15 << 16)
            if v > 0 && v < 150 { out[s.name, default: []].append(v) }
        }
        return out
    }
}

// MARK: - sysctl helpers

private func sysctlInt(_ name: String) -> Int? {
    var v: Int64 = 0; var size = MemoryLayout<Int64>.size
    guard sysctlbyname(name, &v, &size, nil, 0) == 0 else { return nil }
    return size == 4 ? Int(Int32(truncatingIfNeeded: v)) : Int(v)
}
private func sysctlString(_ name: String) -> String? {
    var size = 0
    guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
    var buf = [CChar](repeating: 0, count: size)
    guard sysctlbyname(name, &buf, &size, nil, 0) == 0 else { return nil }
    return String(cString: buf)
}

// MARK: - Model

struct CoreCluster: Identifiable { let id = UUID(); let name: String; let usage: Double; let cores: [Double] }

final class Monitor: ObservableObject {
    static let historyLength = 60
    static let interval: TimeInterval = 2

    @Published var cpuTotal = 0.0
    @Published var clusters: [CoreCluster] = []
    @Published var socTempAvg: Double?
    @Published var socTempMax: Double?
    @Published var ssdTemp: Double?
    @Published var batteryTemp: Double?
    @Published var gpuUsage: Double?
    @Published var memUsed: UInt64 = 0
    @Published var memTotal: UInt64 = ProcessInfo.processInfo.physicalMemory
    @Published var memPressure = "Normal"
    @Published var swapUsed: UInt64 = 0
    @Published var diskFree: Int64 = 0
    @Published var diskTotal: Int64 = 0
    @Published var netIn: Double = 0   // bytes/s
    @Published var netOut: Double = 0
    @Published var cpuHistory: [Double] = []
    @Published var tempHistory: [Double] = []
    @Published var memHistory: [Double] = []

    var memFraction: Double { memTotal == 0 ? 0 : Double(memUsed) / Double(memTotal) }

    private let temps = TempReader()
    private var prevTicks: [[UInt32]] = []
    private var prevNet: (UInt64, UInt64, Date)?
    private var timer: Timer?
    // Cluster layout: perflevels are listed fastest first (0), but CPU indices start at the slowest level.
    private let levels: [(name: String, count: Int)] = {
        let n = sysctlInt("hw.nperflevels") ?? 1
        return (0..<n).map { i in
            (sysctlString("hw.perflevel\(i).name") ?? "Level \(i)", sysctlInt("hw.perflevel\(i).logicalcpu") ?? 0)
        }
    }()

    init() {
        sample()
        let t = Timer(timeInterval: Monitor.interval, repeats: true) { [weak self] _ in self?.sample() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func sample() {
        sampleCPU(); sampleTemps(); sampleGPU(); sampleMemory(); sampleDisk(); sampleNetwork()
        push(&cpuHistory, cpuTotal)
        push(&tempHistory, socTempAvg ?? 0)
        push(&memHistory, memFraction)
    }

    private func push(_ a: inout [Double], _ v: Double) {
        a.append(v); if a.count > Monitor.historyLength { a.removeFirst(a.count - Monitor.historyLength) }
    }

    private func sampleCPU() {
        var count: natural_t = 0
        var info: processor_info_array_t?
        var infoCount: mach_msg_type_number_t = 0
        guard host_processor_info(mach_host_self(), PROCESSOR_CPU_LOAD_INFO, &count, &info, &infoCount) == KERN_SUCCESS,
              let info else { return }
        defer { vm_deallocate(mach_task_self_, vm_address_t(UInt(bitPattern: info)), vm_size_t(Int(infoCount) * MemoryLayout<integer_t>.stride)) }

        var ticks: [[UInt32]] = []
        for i in 0..<Int(count) {
            let b = i * Int(CPU_STATE_MAX)
            ticks.append((0..<Int(CPU_STATE_MAX)).map { UInt32(bitPattern: info[b + $0]) })
        }
        defer { prevTicks = ticks }
        guard prevTicks.count == ticks.count else { return }

        var perCore: [Double] = []
        for (now, old) in zip(ticks, prevTicks) {
            let d = (0..<Int(CPU_STATE_MAX)).map { Double(now[$0] &- old[$0]) }
            let idle = d[Int(CPU_STATE_IDLE)]
            let total = d.reduce(0, +)
            perCore.append(total > 0 ? (total - idle) / total : 0)
        }
        cpuTotal = perCore.isEmpty ? 0 : perCore.reduce(0, +) / Double(perCore.count)

        var result: [CoreCluster] = []
        var start = 0
        for lvl in levels.reversed() where lvl.count > 0 && start + lvl.count <= perCore.count {
            let slice = Array(perCore[start..<start + lvl.count])
            result.append(CoreCluster(name: lvl.name, usage: slice.reduce(0, +) / Double(slice.count), cores: slice))
            start += lvl.count
        }
        clusters = result.reversed()
    }

    private func sampleTemps() {
        let r = temps.read()
        let soc = r.filter { $0.key.hasPrefix("PMU tdie") }.flatMap { $0.value }
        socTempAvg = soc.isEmpty ? nil : soc.reduce(0, +) / Double(soc.count)
        socTempMax = soc.max()
        ssdTemp = r.first { $0.key.hasPrefix("NAND") }?.value.max()
        batteryTemp = r.first { $0.key.lowercased().contains("battery") }?.value.max()
    }

    private func sampleGPU() {
        var it: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &it) == KERN_SUCCESS else { return }
        defer { IOObjectRelease(it) }
        var e = IOIteratorNext(it)
        while e != 0 {
            defer { IOObjectRelease(e); e = IOIteratorNext(it) }
            var props: Unmanaged<CFMutableDictionary>?
            guard IORegistryEntryCreateCFProperties(e, &props, kCFAllocatorDefault, 0) == KERN_SUCCESS,
                  let d = props?.takeRetainedValue() as? [String: Any],
                  let ps = d["PerformanceStatistics"] as? [String: Any],
                  let u = ps["Device Utilization %"] as? NSNumber else { continue }
            gpuUsage = u.doubleValue / 100
        }
    }

    private func sampleMemory() {
        var stats = vm_statistics64()
        var size = mach_msg_type_number_t(MemoryLayout<vm_statistics64>.stride / MemoryLayout<integer_t>.stride)
        let kr = withUnsafeMutablePointer(to: &stats) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(size)) { host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &size) }
        }
        if kr == KERN_SUCCESS {
            let page = UInt64(vm_kernel_page_size)
            // Matches Activity Monitor's "Memory Used": app memory + wired + compressed.
            let app = UInt64(stats.internal_page_count) - UInt64(stats.purgeable_count)
            memUsed = (app + UInt64(stats.wire_count) + UInt64(stats.compressor_page_count)) * page
        }
        switch sysctlInt("kern.memorystatus_vm_pressure_level") ?? 1 {
        case 4: memPressure = "Critical"
        case 2: memPressure = "Warning"
        default: memPressure = "Normal"
        }
        var swap = xsw_usage(); var sz = MemoryLayout<xsw_usage>.size
        if sysctlbyname("vm.swapusage", &swap, &sz, nil, 0) == 0 { swapUsed = swap.xsu_used }
    }

    private func sampleDisk() {
        let url = URL(fileURLWithPath: "/")
        if let v = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey]) {
            diskFree = v.volumeAvailableCapacityForImportantUsage ?? 0
            diskTotal = Int64(v.volumeTotalCapacity ?? 0)
        }
    }

    private func sampleNetwork() {
        var inB: UInt64 = 0, outB: UInt64 = 0
        var ifap: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifap) == 0, let first = ifap else { return }
        defer { freeifaddrs(ifap) }
        for p in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let a = p.pointee
            guard let addr = a.ifa_addr, addr.pointee.sa_family == UInt8(AF_LINK),
                  (a.ifa_flags & UInt32(IFF_LOOPBACK)) == 0, let data = a.ifa_data else { continue }
            let d = data.assumingMemoryBound(to: if_data.self).pointee
            inB += UInt64(d.ifi_ibytes); outB += UInt64(d.ifi_obytes)
        }
        let now = Date()
        if let (pi, po, pt) = prevNet {
            let dt = now.timeIntervalSince(pt)
            // Counters are 32-bit per interface and can wrap; ignore negative deltas.
            if dt > 0 {
                netIn = inB >= pi ? Double(inB - pi) / dt : netIn
                netOut = outB >= po ? Double(outB - po) / dt : netOut
            }
        }
        prevNet = (inB, outB, now)
    }
}

// MARK: - Formatting

private func pct(_ v: Double) -> String { "\(Int((v * 100).rounded()))%" }
private func deg(_ v: Double?) -> String { v.map { "\(Int($0.rounded()))°C" } ?? "—" }
private func bytes(_ v: UInt64) -> String { ByteCountFormatter.string(fromByteCount: Int64(v), countStyle: .memory) }
private func rate(_ v: Double) -> String { ByteCountFormatter.string(fromByteCount: Int64(v), countStyle: .file) + "/s" }

private func loadColor(_ v: Double) -> Color { v > 0.85 ? .red : v > 0.6 ? .orange : .green }
private func tempColor(_ v: Double?) -> Color { guard let v else { return .secondary }; return v > 90 ? .red : v > 75 ? .orange : .green }

// MARK: - Views

struct Sparkline: View {
    let values: [Double]; let maxValue: Double; let color: Color
    var body: some View {
        GeometryReader { g in
            let pts = values.enumerated().map { i, v in
                CGPoint(x: g.size.width * CGFloat(i) / CGFloat(max(Monitor.historyLength - 1, 1)),
                        y: g.size.height * (1 - CGFloat(min(v / maxValue, 1))))
            }
            ZStack {
                Path { p in
                    guard let f = pts.first, let l = pts.last else { return }
                    p.move(to: CGPoint(x: f.x, y: g.size.height)); pts.forEach { p.addLine(to: $0) }
                    p.addLine(to: CGPoint(x: l.x, y: g.size.height)); p.closeSubpath()
                }.fill(color.opacity(0.18))
                Path { p in
                    guard let f = pts.first else { return }
                    p.move(to: f); pts.dropFirst().forEach { p.addLine(to: $0) }
                }.stroke(color, lineWidth: 1.5)
            }
        }
        .frame(height: 34)
        .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(0.05)))
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

struct Bar: View {
    let value: Double; let color: Color
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                Capsule().fill(color).frame(width: g.size.width * CGFloat(min(max(value, 0), 1)))
            }
        }.frame(height: 6)
    }
}

struct Section<Content: View>: View {
    let title: String; let symbol: String; let trailing: String; let trailingColor: Color
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(title, systemImage: symbol).font(.system(size: 12, weight: .semibold))
                Spacer()
                Text(trailing).font(.system(size: 13, weight: .semibold).monospacedDigit()).foregroundStyle(trailingColor)
            }
            content
        }
    }
}

struct Row: View {
    let label: String; let value: String
    var body: some View {
        HStack {
            Text(label).foregroundStyle(.secondary); Spacer()
            Text(value).monospacedDigit()
        }.font(.system(size: 11))
    }
}

struct PanelView: View {
    @ObservedObject var m: Monitor
    @State private var launchAtLogin = SMAppService.mainApp.status == .enabled
    @AppStorage("barStyle") private var barStyle = "compact"

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Section(title: "CPU", symbol: "cpu", trailing: pct(m.cpuTotal), trailingColor: loadColor(m.cpuTotal)) {
                Sparkline(values: m.cpuHistory, maxValue: 1, color: .blue)
                ForEach(m.clusters) { c in
                    HStack(spacing: 8) {
                        Text("\(c.name) ×\(c.cores.count)").font(.system(size: 11)).foregroundStyle(.secondary).frame(width: 110, alignment: .leading)
                        HStack(spacing: 2) {
                            ForEach(Array(c.cores.enumerated()), id: \.offset) { _, v in
                                VStack { Spacer(minLength: 0)
                                    RoundedRectangle(cornerRadius: 1.5).fill(loadColor(v)).frame(height: max(2, 18 * v))
                                }.frame(height: 18).frame(maxWidth: .infinity)
                                 .background(RoundedRectangle(cornerRadius: 1.5).fill(Color.primary.opacity(0.06)))
                            }
                        }
                        Text(pct(c.usage)).font(.system(size: 11).monospacedDigit()).frame(width: 36, alignment: .trailing)
                    }
                }
            }

            Section(title: "Temperature", symbol: "thermometer.medium", trailing: deg(m.socTempAvg), trailingColor: tempColor(m.socTempAvg)) {
                Sparkline(values: m.tempHistory, maxValue: 105, color: .orange)
                Row(label: "SoC average / hottest", value: "\(deg(m.socTempAvg)) / \(deg(m.socTempMax))")
                Row(label: "SSD", value: deg(m.ssdTemp))
                Row(label: "Battery", value: deg(m.batteryTemp))
            }

            Section(title: "Memory", symbol: "memorychip", trailing: pct(m.memFraction), trailingColor: loadColor(m.memFraction)) {
                Sparkline(values: m.memHistory, maxValue: 1, color: .purple)
                Row(label: "Used", value: "\(bytes(m.memUsed)) of \(bytes(m.memTotal))")
                Row(label: "Pressure", value: m.memPressure)
                Row(label: "Swap", value: bytes(m.swapUsed))
            }

            if let g = m.gpuUsage {
                Section(title: "GPU", symbol: "square.stack.3d.up", trailing: pct(g), trailingColor: loadColor(g)) { Bar(value: g, color: loadColor(g)) }
            }

            Section(title: "Disk", symbol: "internaldrive", trailing: "\(bytes(UInt64(max(m.diskFree, 0)))) free", trailingColor: .primary) {
                Bar(value: m.diskTotal > 0 ? 1 - Double(m.diskFree) / Double(m.diskTotal) : 0, color: .teal)
            }

            Section(title: "Network", symbol: "network", trailing: "", trailingColor: .primary) {
                Row(label: "↓ Download", value: rate(m.netIn))
                Row(label: "↑ Upload", value: rate(m.netOut))
            }

            Divider()
            HStack {
                Text("Menu bar").font(.system(size: 11)).foregroundStyle(.secondary)
                Picker("", selection: $barStyle) {
                    Text("Icon").tag("icon")
                    Text("Compact").tag("compact")
                    Text("Full").tag("full")
                }.pickerStyle(.segmented).labelsHidden().controlSize(.small)
            }
            HStack {
                Toggle("Launch at login", isOn: $launchAtLogin)
                    .toggleStyle(.checkbox).font(.system(size: 11))
                    .onChange(of: launchAtLogin) { _, on in
                        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } }
                        catch { launchAtLogin = SMAppService.mainApp.status == .enabled }
                    }
                Spacer()
                Button("Activity Monitor") {
                    NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Utilities/Activity Monitor.app"))
                }.font(.system(size: 11))
                Button("Quit") { NSApp.terminate(nil) }.font(.system(size: 11))
            }
        }
        .padding(16)
        .frame(width: 340)
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let monitor = Monitor()
    private var item: NSStatusItem!
    private let popover = NSPopover()
    private var observer: Any?

    func applicationDidFinishLaunching(_ n: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.target = self
        item.button?.action = #selector(toggle)
        popover.behavior = .transient
        popover.contentViewController = NSHostingController(rootView: PanelView(m: monitor))
        updateTitle()
        observer = monitor.objectWillChange.sink { [weak self] in DispatchQueue.main.async { self?.updateTitle() } }
        NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.updateTitle()
        }
    }

    private func symbol(_ name: String, size: CGFloat) -> NSAttributedString {
        let cfg = NSImage.SymbolConfiguration(pointSize: size, weight: .medium)
        guard let img = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(cfg) else {
            return NSAttributedString()
        }
        img.isTemplate = true
        let a = NSTextAttachment(); a.image = img
        a.bounds = CGRect(x: 0, y: -1.5, width: img.size.width, height: img.size.height)
        return NSAttributedString(attachment: a)
    }

    private func updateTitle() {
        guard let button = item.button else { return }
        let style = UserDefaults.standard.string(forKey: "barStyle") ?? "compact"
        let s = NSMutableAttributedString()

        switch style {
        case "icon":
            // Smallest footprint: a single gauge icon. Details live in the popover.
            button.attributedTitle = s
            let img = NSImage(systemSymbolName: "gauge.with.dots.needle.33percent", accessibilityDescription: "System monitor")?
                .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
            img?.isTemplate = true
            button.image = img
            return
        case "full":
            let font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium)
            let label = NSFont.systemFont(ofSize: 9, weight: .semibold)
            func add(_ t: String, _ f: NSFont, _ c: NSColor = .labelColor) {
                s.append(NSAttributedString(string: t, attributes: [.font: f, .foregroundColor: c, .baselineOffset: f == label ? 1 : 0]))
            }
            add("CPU ", label, .secondaryLabelColor); add(pct(monitor.cpuTotal), font)
            add("  ", font); add(deg(monitor.socTempAvg), font)
            add("  RAM ", label, .secondaryLabelColor); add(pct(monitor.memFraction), font)
        default:
            // Compact: tiny icons instead of labels, no units except °, tight spacing.
            let font = NSFont.monospacedDigitSystemFont(ofSize: 10, weight: .medium)
            let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.labelColor]
            let temp = monitor.socTempAvg.map { "\(Int($0.rounded()))°" } ?? "—"
            s.append(symbol("cpu", size: 10)); s.append(NSAttributedString(string: "\(Int((monitor.cpuTotal * 100).rounded())) ", attributes: attrs))
            s.append(symbol("thermometer.medium", size: 10)); s.append(NSAttributedString(string: "\(temp) ", attributes: attrs))
            s.append(symbol("memorychip", size: 10)); s.append(NSAttributedString(string: "\(Int((monitor.memFraction * 100).rounded()))", attributes: attrs))
        }
        button.image = nil
        button.attributedTitle = s
    }

    @objc private func toggle() {
        guard let b = item.button else { return }
        if popover.isShown { popover.performClose(nil) }
        else {
            popover.show(relativeTo: b.bounds, of: b, preferredEdge: .minY)
            NSApp.activate(ignoringOtherApps: true)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
