import WidgetKit
import SwiftUI
import AppIntents
import ActivityKit

// Time clock widget (office staff), approvals widget (anyone who approves things) and the
// lock-screen / Dynamic Island live timer. Data: netlify/functions/widget.mjs ?view=clock|approvals.

private enum Look {
    static let orange = Color(red: 1.0, green: 0.404, blue: 0.122)
    static let bgTop = Color(red: 0.11, green: 0.11, blue: 0.15)
    static let bgBottom = Color(red: 0.067, green: 0.067, blue: 0.094)
    static let muted = Color.white.opacity(0.6)
    static let green = Color(red: 0.2, green: 0.84, blue: 0.47)
    static let yellow = Color(red: 1.0, green: 0.8, blue: 0.2)
    static let red = Color(red: 1.0, green: 0.36, blue: 0.33)
    static let button = Color.white.opacity(0.12)
    static var background: some View { LinearGradient(colors: [bgTop, bgBottom], startPoint: .top, endPoint: .bottom) }
}

private struct Header: View {
    @Environment(\.pcgTheme) private var t
    let text: String
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(t.accent).frame(width: 7, height: 7).widgetAccentable()
            Text(text).font(.caption2.weight(.semibold)).foregroundStyle(t.muted).lineLimit(1)
        }
    }
}

private struct Message: View {
    @Environment(\.pcgTheme) private var t
    let title: String; let icon: String; let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Header(text: title)
            Spacer(minLength: 0)
            Image(systemName: icon).font(.title3).foregroundStyle(t.accent)
            Text(text).font(.caption).foregroundStyle(t.text).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private func hm(_ minutes: Int?) -> String {
    let m = max(0, minutes ?? 0)
    return "\(m / 60)h \(String(format: "%02d", m % 60))m"
}
private func clockTime(_ d: Date?) -> String { d.map { $0.formatted(date: .omitted, time: .shortened) } ?? "—" }

// MARK: - Time clock

private struct StatusLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.icon.font(.system(size: 7)); configuration.title }
    }
}

enum ClockWidgetState {
    case data(ClockStatus, stale: Bool, confirmingOut: Bool)
    case signedOut, notOffice, notLinked, unavailable
}

struct ClockEntry: TimelineEntry { let date: Date; let state: ClockWidgetState }

struct ClockProvider: TimelineProvider {
    static let sample = ClockStatus(linked: true, state: "in", since: ISO8601DateFormatter().string(from: .now.addingTimeInterval(-13320)),
                                    shiftStart: ISO8601DateFormatter().string(from: .now.addingTimeInterval(-13320)),
                                    workedMinutesToday: 222, workedSecondsToday: 13320, nextActions: ["meal_start", "clock_out"],
                                    punches: [.init(punchType: "clock_in", label: "Clock in", capturedAt: ISO8601DateFormatter().string(from: .now.addingTimeInterval(-13320)))],
                                    periodMinutes: 2310, periodEnd: nil)

    func placeholder(in context: Context) -> ClockEntry { ClockEntry(date: .now, state: .data(Self.sample, stale: false, confirmingOut: false)) }

    func getSnapshot(in context: Context, completion: @escaping (ClockEntry) -> Void) {
        if !context.isPreview, let c = WidgetCache.load(ClockStatus.self, as: "clock") {
            return completion(ClockEntry(date: .now, state: .data(c.value, stale: false, confirmingOut: false)))
        }
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ClockEntry>) -> Void) {
        Task {
            let state = await Self.load()
            var entries = [ClockEntry(date: .now, state: state)]
            // Clock-out confirmation: show "Tap to confirm" now, then go back to normal when it lapses.
            if case .data(let s, let stale, _) = state, let until = ClockOutConfirm.pendingUntil {
                entries = [ClockEntry(date: .now, state: .data(s, stale: stale, confirmingOut: true)),
                           ClockEntry(date: until, state: .data(s, stale: stale, confirmingOut: false))]
            }
            completion(Timeline(entries: entries, policy: .after(.now.addingTimeInterval(15 * 60))))
        }
    }

    private static func load() async -> ClockWidgetState {
        guard let key = WidgetKeyStore.load() else { return .signedOut }
        do {
            let s = try await WidgetAPI.fetchClock(widgetKey: key)
            if !s.linked { return .notLinked }
            WidgetCache.save(s, as: "clock")
            return .data(s, stale: false, confirmingOut: false)
        } catch WidgetAPIError.signedOut {
            return .signedOut
        } catch WidgetAPIError.noWidget {
            return .notOffice
        } catch {
            if let c = WidgetCache.load(ClockStatus.self, as: "clock") { return .data(c.value, stale: true, confirmingOut: false) }
            return .unavailable
        }
    }
}

private struct StatusLine: View {
    @Environment(\.pcgTheme) private var t
    let s: ClockStatus
    var body: some View {
        switch s.state {
        case "in": Label("On the clock", systemImage: "circle.fill").labelStyle(StatusLabel()).foregroundStyle(t.up)
        case "meal": Label("On meal", systemImage: "cup.and.saucer.fill").labelStyle(StatusLabel()).foregroundStyle(t.warn)
        default: Label("Clocked out", systemImage: "moon.fill").labelStyle(StatusLabel()).foregroundStyle(t.muted)
        }
    }
}

private struct BigTimer: View {
    @Environment(\.pcgTheme) private var t
    let s: ClockStatus
    var body: some View {
        Group {
            switch s.state {
            case "in": Text(s.workedTimerStart(), style: .timer)
            case "meal": Text(s.sinceDate ?? .now, style: .timer)
            default: Text(hm(s.workedMinutesToday))
            }
        }
        .font(.system(size: 26, weight: .bold, design: .rounded)).monospacedDigit()
        .foregroundStyle(t.text).lineLimit(1).minimumScaleFactor(0.6)
        .widgetAccentable()
    }
}

private struct Subline: View {
    @Environment(\.pcgTheme) private var t
    let s: ClockStatus
    var body: some View {
        Group {
            switch s.state {
            case "in": Text("worked today · in \(clockTime(ClockStatus.date(s.shiftStart)))")
            case "meal": Text("meal since \(clockTime(s.sinceDate))")
            default: Text(s.punches?.isEmpty == false ? "worked today" : "not clocked in yet")
            }
        }.font(.system(size: 10)).foregroundStyle(t.muted).lineLimit(1)
    }
}

private struct PunchButtons: View {
    @Environment(\.pcgTheme) private var t
    @Environment(\.widgetFamily) private var family
    let s: ClockStatus; let confirmingOut: Bool
    var body: some View {
        if confirmingOut {
            Button(intent: PunchIntent(punchType: "clock_out", confirmed: true)) {
                Label(family == .systemSmall ? "Confirm out" : "Tap to confirm clock out", systemImage: "checkmark").font(.caption2.weight(.bold))
                    .frame(maxWidth: .infinity).padding(.vertical, 7)
                    .background(t.dangerFill, in: RoundedRectangle(cornerRadius: 10)).foregroundStyle(t.primaryText)
            }.buttonStyle(.plain)
        } else {
            HStack(spacing: 6) {
                ForEach(s.nextActions ?? [], id: \.self) { action in
                    Button(intent: PunchIntent(punchType: action)) {
                        Label(Self.label(action, short: family == .systemSmall && (s.nextActions?.count ?? 0) > 1),
                              systemImage: Self.icon(action))
                            .font(.caption2.weight(.bold)).lineLimit(1).minimumScaleFactor(0.8)
                            .frame(maxWidth: .infinity).padding(.vertical, 7)
                            .background(action == "clock_in" || action == "meal_end" ? t.primaryFill : t.buttonFill,
                                        in: RoundedRectangle(cornerRadius: 10))
                            .foregroundStyle(action == "clock_in" || action == "meal_end" ? t.primaryText : t.buttonText)
                    }.buttonStyle(.plain)
                }
            }
        }
    }
    static func label(_ a: String, short: Bool = false) -> String {
        if short && a == "clock_out" { return "Out" }
        return ["clock_in": "Clock in", "meal_start": "Meal", "meal_end": "End meal", "clock_out": "Clock out"][a] ?? a
    }
    static func icon(_ a: String) -> String {
        ["clock_in": "play.fill", "meal_start": "cup.and.saucer.fill", "meal_end": "play.fill", "clock_out": "stop.fill"][a] ?? "clock"
    }
}

private struct ClockSmall: View {
    @Environment(\.pcgTheme) private var t
    let s: ClockStatus; let stale: Bool; let confirmingOut: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack { Header(text: "Time clock"); if stale { Image(systemName: "wifi.slash").font(.system(size: 8)).foregroundStyle(t.muted) } }
            Spacer(minLength: 0)
            StatusLine(s: s).font(.caption2.weight(.semibold))
            BigTimer(s: s)
            Subline(s: s)
            Spacer(minLength: 4)
            PunchButtons(s: s, confirmingOut: confirmingOut)
        }
    }
}

private struct ClockMedium: View {
    @Environment(\.pcgTheme) private var t
    let s: ClockStatus; let stale: Bool; let confirmingOut: Bool
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            ClockSmall(s: s, stale: stale, confirmingOut: confirmingOut)
            VStack(alignment: .leading, spacing: 4) {
                Text("TODAY").font(.system(size: 9, weight: .semibold)).foregroundStyle(t.muted)
                if let punches = s.punches, !punches.isEmpty {
                    ForEach(Array(punches.suffix(4).enumerated()), id: \.offset) { _, p in
                        HStack {
                            Text(p.label).foregroundStyle(t.muted)
                            Spacer()
                            Text(clockTime(ClockStatus.date(p.capturedAt))).foregroundStyle(t.text)
                        }.font(.system(size: 11))
                    }
                } else {
                    Text("No punches yet").font(.system(size: 11)).foregroundStyle(t.muted)
                }
                Spacer(minLength: 0)
                Text("PAY PERIOD SO FAR").font(.system(size: 9, weight: .semibold)).foregroundStyle(t.muted)
                Text(hm(s.periodMinutes)).font(.system(size: 16, weight: .bold, design: .rounded)).foregroundStyle(t.text)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct ClockWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ClockEntry
    var body: some View {
        Group {
            switch entry.state {
            case .data(let s, let stale, let confirming):
                switch family {
                case .accessoryRectangular:
                    VStack(alignment: .leading, spacing: 0) {
                        StatusLine(s: s).font(.caption2.weight(.semibold)).widgetAccentable()
                        BigTimer(s: s).font(.headline)
                        Subline(s: s)
                    }
                case .accessoryInline:
                    if s.state == "in" { Text("On the clock · \(hm(s.workedMinutesToday))") }
                    else if s.state == "meal" { Text("On meal since \(clockTime(s.sinceDate))") }
                    else { Text("Clocked out · \(hm(s.workedMinutesToday)) today") }
                case .systemMedium: ClockMedium(s: s, stale: stale, confirmingOut: confirming)
                default: ClockSmall(s: s, stale: stale, confirmingOut: confirming)
                }
            case .signedOut: Message(title: "Time clock", icon: "person.crop.circle.badge.exclamationmark", text: "Open PCG Portal and sign in to use the time clock.")
            case .notOffice: Message(title: "Time clock", icon: "clock", text: "The time clock is for office staff.")
            case .notLinked: Message(title: "Time clock", icon: "link", text: "Your time clock isn't set up yet. Ask IT to link you to Paycor.")
            case .unavailable: Message(title: "Time clock", icon: "wifi.slash", text: "Can't reach PCG Portal right now.")
            }
        }
        .modifier(PCGThemed())
    }
}

struct PCGClockWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: PCGShared.clockKind, provider: ClockProvider()) { ClockWidgetView(entry: $0) }
            .configurationDisplayName("Time Clock")
            .description("Clock in, take a meal and clock out without opening the app.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

// MARK: - Lock screen / Dynamic Island live timer

struct ClockLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ClockActivityAttributes.self) { context in
            let st = context.state
            HStack(spacing: 12) {
                ZStack {
                    Circle().fill(st.state == "meal" ? Look.yellow : Look.orange).frame(width: 38, height: 38)
                    Image(systemName: st.state == "meal" ? "cup.and.saucer.fill" : "clock.fill").foregroundStyle(.white)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(st.state == "meal" ? "On meal" : "On the clock").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    Text(st.state == "meal" ? "PCG Portal · meal timer" : "PCG Portal · worked today")
                        .font(.caption2).foregroundStyle(Look.muted)
                }
                Spacer()
                Text(st.timerStart, style: .timer).monospacedDigit()
                    .font(.system(size: 26, weight: .bold, design: .rounded))
                    .foregroundStyle(st.state == "meal" ? Look.yellow : Look.green)
                    .multilineTextAlignment(.trailing).frame(maxWidth: 120)
            }
            .padding(14)
            .activityBackgroundTint(Look.bgBottom)
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let st = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(st.state == "meal" ? "On meal" : "On the clock", systemImage: st.state == "meal" ? "cup.and.saucer.fill" : "clock.fill")
                        .font(.caption.weight(.semibold)).foregroundStyle(st.state == "meal" ? Look.yellow : Look.green)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(st.timerStart, style: .timer).monospacedDigit().font(.title3.weight(.bold)).multilineTextAlignment(.trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(st.shiftStart.map { "Clocked in at \(clockTime($0))" } ?? "PCG Portal time clock")
                        .font(.caption2).foregroundStyle(Look.muted)
                }
            } compactLeading: {
                Image(systemName: st.state == "meal" ? "cup.and.saucer.fill" : "clock.fill")
                    .foregroundStyle(st.state == "meal" ? Look.yellow : Look.orange)
            } compactTrailing: {
                Text(st.timerStart, style: .timer).monospacedDigit().frame(maxWidth: 56)
                    .foregroundStyle(st.state == "meal" ? Look.yellow : Look.green)
            } minimal: {
                Image(systemName: "clock.fill").foregroundStyle(Look.orange)
            }
        }
    }
}

// MARK: - Approvals

enum ApprovalsWidgetState {
    case data(ApprovalsSummary, stale: Bool)
    case signedOut, unavailable
}

struct ApprovalsEntry: TimelineEntry { let date: Date; let state: ApprovalsWidgetState }

struct ApprovalsProvider: TimelineProvider {
    static let sample = ApprovalsSummary(total: 7, overdue: 2, overdueHours: 3, oldestAt: nil, byKind: [
        .init(kind: "pay", label: "Pay rate changes", count: 3), .init(kind: "timeoff", label: "Time off requests", count: 2),
        .init(kind: "violation", label: "Violation notices", count: 1), .init(kind: "missing", label: "Missing hours", count: 1)])

    func placeholder(in context: Context) -> ApprovalsEntry { ApprovalsEntry(date: .now, state: .data(Self.sample, stale: false)) }

    func getSnapshot(in context: Context, completion: @escaping (ApprovalsEntry) -> Void) {
        if !context.isPreview, let c = WidgetCache.load(ApprovalsSummary.self, as: "approvals") {
            return completion(ApprovalsEntry(date: .now, state: .data(c.value, stale: false)))
        }
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ApprovalsEntry>) -> Void) {
        Task {
            let state: ApprovalsWidgetState
            if let key = WidgetKeyStore.load() {
                do {
                    let s = try await WidgetAPI.fetchApprovals(widgetKey: key)
                    WidgetCache.save(s, as: "approvals")
                    state = .data(s, stale: false)
                } catch WidgetAPIError.signedOut {
                    state = .signedOut
                } catch {
                    if let c = WidgetCache.load(ApprovalsSummary.self, as: "approvals") { state = .data(c.value, stale: true) }
                    else { state = .unavailable }
                }
            } else { state = .signedOut }
            completion(Timeline(entries: [ApprovalsEntry(date: .now, state: state)], policy: .after(.now.addingTimeInterval(15 * 60))))
        }
    }
}

private struct ApprovalsSmall: View {
    @Environment(\.pcgTheme) private var t
    let s: ApprovalsSummary; let stale: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack { Header(text: "Approvals"); if stale { Image(systemName: "wifi.slash").font(.system(size: 8)).foregroundStyle(t.muted) } }
            Spacer(minLength: 0)
            Text("\(s.total)").font(.system(size: 44, weight: .bold, design: .rounded)).foregroundStyle(t.text).widgetAccentable()
            Text(s.total == 0 ? "all caught up" : "waiting for you").font(.caption).foregroundStyle(t.muted)
            Spacer(minLength: 0)
            if s.overdue > 0 {
                Label("\(s.overdue) over \(s.overdueHours) hours", systemImage: "exclamationmark.circle")
                    .font(.caption2.weight(.semibold)).foregroundStyle(t.down)
            } else if s.total == 0 {
                Label("Nothing to sign", systemImage: "checkmark.circle").font(.caption2.weight(.semibold)).foregroundStyle(t.up)
            }
        }
    }
}

private struct ApprovalsMedium: View {
    @Environment(\.pcgTheme) private var t
    let s: ApprovalsSummary; let stale: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Header(text: "Waiting for your approval")
                Spacer()
                Text("\(s.total)").font(.caption.weight(.bold)).padding(.horizontal, 8).padding(.vertical, 1)
                    .background(s.total > 0 ? t.primaryFill : t.buttonFill, in: Capsule()).foregroundStyle(s.total > 0 ? t.primaryText : t.text)
            }
            if s.total == 0 {
                Spacer(minLength: 0)
                Label("All caught up. Nothing is waiting for you.", systemImage: "checkmark.circle")
                    .font(.caption).foregroundStyle(t.up)
                Spacer(minLength: 0)
            } else {
                ForEach(Array(s.byKind.prefix(4).enumerated()), id: \.offset) { _, k in
                    HStack {
                        Text(k.label).font(.caption).foregroundStyle(t.text).lineLimit(1)
                        Spacer()
                        Text("\(k.count)").font(.caption.weight(.bold)).foregroundStyle(t.text)
                    }
                    Divider().overlay(t.divider)
                }
                Spacer(minLength: 0)
                if s.overdue > 0 {
                    Label("\(s.overdue) waiting over \(s.overdueHours) hours", systemImage: "exclamationmark.circle")
                        .font(.caption2.weight(.semibold)).foregroundStyle(t.down)
                }
            }
        }
    }
}

struct ApprovalsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ApprovalsEntry
    var body: some View {
        Group {
            switch entry.state {
            case .data(let s, let stale):
                switch family {
                case .accessoryCircular:
                    VStack(spacing: 0) {
                        Text("\(s.total)").font(.title2.weight(.bold))
                        Text("to sign").font(.system(size: 9))
                    }
                case .accessoryRectangular:
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Approvals").font(.caption2.weight(.semibold)).widgetAccentable()
                        Text(s.total == 0 ? "All caught up" : "\(s.total) waiting for you").font(.headline)
                        if s.overdue > 0 { Text("\(s.overdue) over \(s.overdueHours) hours").font(.caption2) }
                    }
                case .accessoryInline:
                    Text(s.total == 0 ? "No approvals waiting" : "\(s.total) approvals waiting")
                case .systemMedium: ApprovalsMedium(s: s, stale: stale)
                default: ApprovalsSmall(s: s, stale: stale)
                }
            case .signedOut: Message(title: "Approvals", icon: "person.crop.circle.badge.exclamationmark", text: "Open PCG Portal and sign in to see your approvals.")
            case .unavailable: Message(title: "Approvals", icon: "wifi.slash", text: "Can't reach PCG Portal right now.")
            }
        }
        .modifier(PCGThemed())
    }
}

struct PCGApprovalsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: PCGShared.approvalsKind, provider: ApprovalsProvider()) { ApprovalsWidgetView(entry: $0) }
            .configurationDisplayName("Approvals")
            .description("How many requests are waiting for you to sign.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

// MARK: - Control Center buttons (iOS 18+)

@available(iOS 18.0, *)
struct ClockInControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "PCGClockInControl") {
            ControlWidgetButton(action: ClockInIntent()) {
                Label("Clock In", systemImage: "play.circle.fill")
            }
        }
        .displayName("PCG Clock In")
        .description("Clock in on the PCG Portal time clock.")
    }
}

@available(iOS 18.0, *)
struct ClockOutControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "PCGClockOutControl") {
            ControlWidgetButton(action: ClockOutIntent()) {
                Label("Clock Out", systemImage: "stop.circle.fill")
            }
        }
        .displayName("PCG Clock Out")
        .description("Clock out on the PCG Portal time clock (asks to confirm).")
    }
}
