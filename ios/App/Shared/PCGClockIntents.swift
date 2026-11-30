import Foundation
import AppIntents
import ActivityKit
import WidgetKit

// Time clock buttons and the lock-screen live timer — compiled into BOTH the app and the widget.
//
// The widget's buttons run PunchIntent. It is a LiveActivityIntent, so iOS runs it in the app's
// process (even in the background), which is what lets it start/update/end the lock-screen timer.
// The phone must be unlocked to punch (authenticationPolicy), Clock out needs a second tap to
// confirm, and the portal only accepts the next punch that makes sense (widget.mjs).

@available(iOS 17.0, *)
struct ClockActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var state: String        // "in" | "meal"
        var timerStart: Date     // "in": now − worked today (timer shows worked time); "meal": meal start
        var shiftStart: Date?
    }
    var startedAt: Date
}

/// Clock out asks for a second tap within a few seconds.
enum ClockOutConfirm {
    private static let key = "clockOutConfirmUntil"
    static let window: TimeInterval = 12
    static var pendingUntil: Date? {
        guard let d = PCGShared.defaults?.object(forKey: key) as? Date, d > .now else { return nil }
        return d
    }
    static func arm() { PCGShared.defaults?.set(Date().addingTimeInterval(window), forKey: key) }
    static func clear() { PCGShared.defaults?.removeObject(forKey: key) }
}

@available(iOS 17.0, *)
struct PunchIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Time clock punch"
    static var description = IntentDescription("Clock in, start or end a meal, or clock out on the PCG Portal time clock.")
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    static var openAppWhenRun: Bool = false
    static var isDiscoverable: Bool = false

    @Parameter(title: "Punch") var punchType: String
    @Parameter(title: "Confirmed") var confirmed: Bool

    init() { punchType = "clock_in"; confirmed = false }
    init(punchType: String, confirmed: Bool = false) {
        self.punchType = punchType
        self.confirmed = confirmed
    }

    func perform() async throws -> some IntentResult {
        defer { WidgetCenter.shared.reloadTimelines(ofKind: PCGShared.clockKind) }
        if punchType == "clock_out" && !confirmed {
            ClockOutConfirm.arm()
            return .result()
        }
        ClockOutConfirm.clear()
        guard let key = WidgetKeyStore.load() else { return .result() }
        do {
            let status = try await WidgetAPI.punch(punchType, widgetKey: key)
            WidgetCache.save(status, as: "clock")
            await ClockLiveActivity.sync(status)
        } catch WidgetAPIError.conflict {
            // Someone punched from the portal screen in the meantime: just show the real state.
            if let status = try? await WidgetAPI.fetchClock(widgetKey: key) {
                WidgetCache.save(status, as: "clock")
                await ClockLiveActivity.sync(status)
            }
        }
        return .result()
    }
}

@available(iOS 17.0, *)
enum ClockLiveActivity {
    /// Makes the lock-screen timer match the clock: running while on the clock or on a meal, gone
    /// when clocked out. iOS ends a live activity after 8 hours, so one older than 7 is restarted.
    static func sync(_ s: ClockStatus) async {
        let current = Activity<ClockActivityAttributes>.activities
        guard s.linked, let state = s.state, state == "in" || state == "meal" else {
            for a in current { await a.end(nil, dismissalPolicy: .immediate) }
            return
        }
        let timerStart = state == "in" ? s.workedTimerStart() : (s.sinceDate ?? .now)
        let content = ActivityContent(
            state: ClockActivityAttributes.ContentState(state: state, timerStart: timerStart,
                                                       shiftStart: ClockStatus.date(s.shiftStart)),
            staleDate: nil)
        if let a = current.first, Date().timeIntervalSince(a.attributes.startedAt) < 7 * 3600 {
            await a.update(content)
            for extra in current.dropFirst() { await extra.end(nil, dismissalPolicy: .immediate) }
            return
        }
        for a in current { await a.end(nil, dismissalPolicy: .immediate) }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        _ = try? Activity.request(attributes: ClockActivityAttributes(startedAt: .now), content: content)
    }

    static func endAll() async {
        for a in Activity<ClockActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
    }
}

// MARK: - Siri / Action Button / Control Center

/// What Siri says, worked out from the clock before and after the punch.
enum ClockSpeech {
    static func time(_ d: Date?) -> String { (d ?? .now).formatted(date: .omitted, time: .shortened) }
    static func duration(minutes: Int?) -> String {
        let m = max(0, minutes ?? 0)
        let h = m / 60, r = m % 60
        if h == 0 { return "\(r) minute\(r == 1 ? "" : "s")" }
        return "\(h) hour\(h == 1 ? "" : "s")\(r > 0 ? " \(r) minute\(r == 1 ? "" : "s")" : "")"
    }
}

@available(iOS 17.0, *)
enum ClockIntentError: Error, CustomLocalizedStringResourceConvertible {
    case signedOut, notOffice, notLinked, unavailable
    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .signedOut: return "Open PCG Portal and sign in first."
        case .notOffice: return "The PCG time clock is only for office staff."
        case .notLinked: return "Your time clock isn't set up yet. Ask IT to link you to Paycor."
        case .unavailable: return "Couldn't reach PCG Portal. Check your connection and try again."
        }
    }
}

@available(iOS 17.0, *)
enum SiriClock {
    static func key() throws -> String {
        guard let k = WidgetKeyStore.load() else { throw ClockIntentError.signedOut }
        return k
    }

    static func status(_ key: String) async throws -> ClockStatus {
        do {
            let s = try await WidgetAPI.fetchClock(widgetKey: key)
            guard s.linked else { throw ClockIntentError.notLinked }
            return s
        } catch WidgetAPIError.signedOut { throw ClockIntentError.signedOut }
        catch WidgetAPIError.noWidget { throw ClockIntentError.notOffice }
        catch let e as ClockIntentError { throw e }
        catch { throw ClockIntentError.unavailable }
    }

    /// Sends the punch (source "siri"), then updates the widget and the lock-screen timer.
    static func punch(_ type: String, key: String) async throws -> ClockStatus {
        do {
            let s = try await WidgetAPI.punch(type, widgetKey: key, source: "siri")
            WidgetCache.save(s, as: "clock")
            WidgetCenter.shared.reloadTimelines(ofKind: PCGShared.clockKind)
            await ClockLiveActivity.sync(s)
            return s
        } catch WidgetAPIError.signedOut { throw ClockIntentError.signedOut }
        catch WidgetAPIError.noWidget { throw ClockIntentError.notOffice }
        catch { throw ClockIntentError.unavailable }
    }
}

@available(iOS 17.0, *)
struct ClockInIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Clock In"
    static var description = IntentDescription("Clock in on the PCG Portal time clock.")
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    static var openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let key = try SiriClock.key()
        let before = try await SiriClock.status(key)
        switch before.state {
        case "in":
            return .result(dialog: "You're already clocked in, since \(ClockSpeech.time(ClockStatus.date(before.shiftStart))).")
        case "meal":
            return .result(dialog: "You're on a meal break. End it on the PCG Portal time clock first.")
        default:
            let after = try await SiriClock.punch("clock_in", key: key)
            return .result(dialog: "You're clocked in at \(ClockSpeech.time(after.sinceDate)).")
        }
    }
}

@available(iOS 17.0, *)
struct ClockOutIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Clock Out"
    static var description = IntentDescription("Clock out on the PCG Portal time clock.")
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    static var openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let key = try SiriClock.key()
        let before = try await SiriClock.status(key)
        guard before.state == "in" || before.state == "meal" else {
            return .result(dialog: "You're not clocked in right now.")
        }
        // Clock out always asks first, so a misheard request never ends someone's shift.
        try await requestConfirmation(
            result: .result(dialog: "Clock out now? You've worked \(ClockSpeech.duration(minutes: before.workedMinutesToday)) today."),
            confirmationActionName: .custom(acceptLabel: "Clock Out", acceptAlternatives: ["Yes", "Clock me out"],
                                            denyLabel: "Cancel", denyAlternatives: ["No", "Not yet"]))
        let after = try await SiriClock.punch("clock_out", key: key)
        return .result(dialog: "You're clocked out. You worked \(ClockSpeech.duration(minutes: after.workedMinutesToday)) today.")
    }
}
