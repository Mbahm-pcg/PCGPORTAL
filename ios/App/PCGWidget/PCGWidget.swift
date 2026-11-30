import WidgetKit
import SwiftUI

// PCG Portal sales widget: today's sales, vs the same time last week, labor % and week to date,
// for the stores the signed-in person may see (network / their districts / their store — decided
// by the portal, netlify/functions/widget.mjs). Refreshes about every 15 minutes; the source data
// (Pulse "today so far") updates every 30.

// MARK: - Timeline

enum WidgetState {
    case data(WidgetSummary, stale: Bool)
    case signedOut
    case noWidget
    case unavailable
}

struct SalesEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct SalesProvider: TimelineProvider {
    func placeholder(in context: Context) -> SalesEntry {
        SalesEntry(date: .now, state: .data(.sample, stale: false))
    }

    func getSnapshot(in context: Context, completion: @escaping (SalesEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        if let cached = SummaryCache.load() {
            return completion(SalesEntry(date: .now, state: .data(cached.summary, stale: false)))
        }
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SalesEntry>) -> Void) {
        Task {
            let state = await Self.load()
            let next = Calendar.current.date(byAdding: .minute, value: 15, to: .now) ?? .now.addingTimeInterval(900)
            completion(Timeline(entries: [SalesEntry(date: .now, state: state)], policy: .after(next)))
        }
    }

    private static func load() async -> WidgetState {
        guard let key = WidgetKeyStore.load() else { return .signedOut }
        do {
            let summary = try await WidgetAPI.fetchSummary(widgetKey: key)
            SummaryCache.save(summary)
            return .data(summary, stale: false)
        } catch WidgetAPIError.signedOut {
            WidgetKeyStore.clear(); SummaryCache.clear()
            return .signedOut
        } catch WidgetAPIError.noWidget {
            SummaryCache.clear()
            return .noWidget
        } catch {
            if let cached = SummaryCache.load() { return .data(cached.summary, stale: true) }
            return .unavailable
        }
    }
}

// MARK: - Look (colours come from PCGWidgetTheme.swift)

private func money(_ v: Double, compact: Bool = true) -> String {
    if compact && v >= 1_000_000 { return String(format: "$%.2fM", v / 1_000_000) }
    if compact && v >= 10_000 { return String(format: "$%.1fk", v / 1_000) }
    let f = NumberFormatter()
    f.numberStyle = .currency; f.currencyCode = "USD"; f.maximumFractionDigits = 0
    return f.string(from: NSNumber(value: v)) ?? "$\(Int(v))"
}

private func pctText(_ p: Double?) -> String {
    guard let p else { return "—" }
    return String(format: "%@%.1f%%", p >= 0 ? "▲ " : "▼ ", abs(p))
}

private func timeText(_ d: Date?) -> String {
    guard let d else { return "" }
    return d.formatted(date: .omitted, time: .shortened)
}

private struct ScopeHeader: View {
    @Environment(\.pcgTheme) private var t
    let label: String
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(t.accent).frame(width: 7, height: 7).widgetAccentable()
            Text(label).font(.caption2.weight(.semibold)).foregroundStyle(t.muted).lineLimit(1)
        }
    }
}

private struct Delta: View {
    @Environment(\.pcgTheme) private var t
    let pct: Double?
    let suffix: String
    var body: some View {
        if let pct {
            Text(pctText(pct) + suffix)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(pct >= 0 ? t.up : t.down)
                .lineLimit(1).minimumScaleFactor(0.8)
        } else {
            Text("No comparison yet").font(.caption2).foregroundStyle(t.muted)
        }
    }
}

private struct Footer: View {
    @Environment(\.pcgTheme) private var t
    let s: WidgetSummary
    let stale: Bool
    var body: some View {
        HStack(spacing: 4) {
            if stale { Image(systemName: "wifi.slash").font(.system(size: 8)) }
            Text("Updated \(timeText(s.asOfDate))")
        }
        .font(.system(size: 9)).foregroundStyle(t.muted)
    }
}

private struct SmallView: View {
    @Environment(\.pcgTheme) private var t
    let s: WidgetSummary; let stale: Bool
    var showLabor = true   // medium/large show labor in their own column instead
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            ScopeHeader(label: s.scope.label)
            Spacer(minLength: 0)
            Text(money(s.sales))
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .foregroundStyle(t.text).minimumScaleFactor(0.6).lineLimit(1)
                .widgetAccentable()
            Text("Sales today").font(.caption2).foregroundStyle(t.muted)
            Delta(pct: s.vsLastWeek?.pct, suffix: " vs last wk")
            Spacer(minLength: 0)
            if showLabor {
                HStack {
                    Text("Labor").foregroundStyle(t.muted)
                    Text(s.laborPct.map { String(format: "%.1f%%", $0) } ?? "—").foregroundStyle(t.labor(s.laborPct))
                    LaborWarning(pct: s.laborPct).foregroundStyle(t.labor(s.laborPct))
                }.font(.caption2.weight(.semibold))
            }
            Footer(s: s, stale: stale)
        }
    }
}

private struct MediumView: View {
    @Environment(\.pcgTheme) private var t
    let s: WidgetSummary; let stale: Bool
    var body: some View {
        // Two equal halves, so a bigger widget (e.g. the iPhone Duo's inner screen) spreads out evenly
        // instead of leaving a gap at the right.
        HStack(alignment: .top, spacing: 14) {
            SmallView(s: s, stale: stale, showLabor: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .leading, spacing: 8) {
                Stat(title: "Week to date", value: money(s.wtd.sales)) { Delta(pct: s.wtd.pct, suffix: " vs last wk") }
                Stat(title: "Labor today", value: s.laborPct.map { String(format: "%.1f%%", $0) } ?? "—",
                     valueColor: t.labor(s.laborPct)) {
                    Text("Target under \(Int(s.laborThresholdPct ?? 23))%").font(.caption2).foregroundStyle(t.muted)
                }
                Stat(title: s.scope.kind == "store" ? "Store" : "Stores reporting", value: s.scope.kind == "store" ? "Open" : "\(s.storesReporting)") { EmptyView() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct Stat<Extra: View>: View {
    @Environment(\.pcgTheme) private var t
    let title: String; let value: String
    var valueColor: Color? = nil
    @ViewBuilder let extra: () -> Extra
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title.uppercased()).font(.system(size: 9, weight: .semibold)).foregroundStyle(t.muted)
            Text(value).font(.system(size: 17, weight: .bold, design: .rounded)).foregroundStyle(valueColor ?? t.text)
                .lineLimit(1).minimumScaleFactor(0.7)
            extra()
        }
    }
}

private struct LargeView: View {
    @Environment(\.pcgTheme) private var t
    let s: WidgetSummary; let stale: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            MediumView(s: s, stale: stale).frame(maxHeight: 150)
            Divider().overlay(t.divider)
            Text(s.scope.kind == "store" ? "TODAY" : "TOP STORES TODAY")
                .font(.system(size: 9, weight: .semibold)).foregroundStyle(t.muted)
            ForEach(Array(s.topStores.enumerated()), id: \.element.pc) { i, store in
                HStack(spacing: 8) {
                    Text("\(i + 1)").font(.caption2.weight(.bold)).foregroundStyle(t.accent).frame(width: 12)
                    Text(store.name).font(.caption.weight(.medium)).foregroundStyle(t.text).lineLimit(1)
                    Spacer()
                    Text(money(store.sales, compact: false)).font(.caption.weight(.semibold)).foregroundStyle(t.text)
                    HStack(spacing: 2) {
                        LaborWarning(pct: store.laborPct)
                        Text(store.laborPct.map { String(format: "%.1f%%", $0) } ?? "—")
                    }
                    .font(.caption2.weight(.semibold)).foregroundStyle(t.labor(store.laborPct))
                    .frame(width: 50, alignment: .trailing)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

private struct MessageView: View {
    @Environment(\.pcgTheme) private var t
    let icon: String; let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ScopeHeader(label: "PCG Portal")
            Spacer(minLength: 0)
            Image(systemName: icon).font(.title3).foregroundStyle(t.accent)
            Text(text).font(.caption).foregroundStyle(t.text).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct SalesWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SalesEntry

    var body: some View {
        Group {
            switch entry.state {
            case .data(let s, let stale):
                switch family {
                case .accessoryInline:
                    Text("\(s.scope.kind == "all" ? "PCG" : s.scope.label) \(money(s.sales)) \(s.vsLastWeek?.pct.map { pctText($0) } ?? "")")
                case .accessoryRectangular:
                    VStack(alignment: .leading, spacing: 0) {
                        Text(s.scope.label).font(.caption2.weight(.semibold)).widgetAccentable()
                        Text(money(s.sales)).font(.headline)
                        Text("\(s.vsLastWeek?.pct.map { pctText($0) } ?? "—") · Labor \(s.laborPct.map { String(format: "%.1f%%", $0) } ?? "—")")
                            .font(.caption2)
                    }
                case .systemMedium: MediumView(s: s, stale: stale)
                case .systemLarge: LargeView(s: s, stale: stale)
                default: SmallView(s: s, stale: stale)
                }
            case .signedOut:
                if family == .accessoryInline || family == .accessoryRectangular { Text("Sign in to PCG Portal") }
                else { MessageView(icon: "person.crop.circle.badge.exclamationmark", text: "Open PCG Portal and sign in to see today's sales.") }
            case .noWidget:
                if family == .accessoryInline || family == .accessoryRectangular { Text("PCG Portal") }
                else { MessageView(icon: "lock", text: "Sales aren't available for your account.") }
            case .unavailable:
                if family == .accessoryInline || family == .accessoryRectangular { Text("PCG sales unavailable") }
                else { MessageView(icon: "wifi.slash", text: "Can't reach PCG Portal right now.") }
            }
        }
        .modifier(PCGThemed())
    }
}

// MARK: - Widget

struct PCGSalesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: PCGShared.widgetKind, provider: SalesProvider()) { entry in
            SalesWidgetView(entry: entry)
        }
        .configurationDisplayName("PCG Sales")
        .description("Today's sales, vs last week and labor %, for your stores.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct PCGWidgetBundle: WidgetBundle {
    var body: some Widget {
        PCGSalesWidget()
        PCGClockWidget()
        PCGApprovalsWidget()
        ClockLiveActivityWidget()
        if #available(iOS 18.0, *) {
            ClockInControl()
            ClockOutControl()
        }
    }
}

// MARK: - Sample (gallery / placeholder)

extension WidgetSummary {
    static let sample = WidgetSummary(
        scope: .init(kind: "all", label: "PCG Network"), busDt: nil,
        asOf: ISO8601DateFormatter().string(from: .now), storesReporting: 45,
        sales: 80_712, laborPct: 21.0, laborThresholdPct: 23,
        vsLastWeek: .init(pct: 4.2, throughHour: 10),
        wtd: .init(sales: 412_380, pct: 3.1),
        topStores: [
            .init(pc: "1", name: "520 Pennsylvania Ave", sales: 3194, laborPct: 12.9),
            .init(pc: "2", name: "1402 Brace Rd", sales: 3078, laborPct: 24.0),
            .init(pc: "3", name: "8200 Roosevelt Blvd", sales: 2824, laborPct: 19.7),
            .init(pc: "4", name: "9834 Bustleton Ave", sales: 2655, laborPct: 18.9),
            .init(pc: "5", name: "221 W Hunting Park Ave", sales: 2601, laborPct: 16.8),
        ])
}
