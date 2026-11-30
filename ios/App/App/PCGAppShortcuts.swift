import AppIntents

/// Siri phrases (and the Action Button / Shortcuts entries) for the PCG time clock.
/// Apple requires the app's name in every phrase; for an exact "Hey Siri, clock me in", a person can
/// make a personal shortcut with that name in the Shortcuts app that runs "Clock In".
@available(iOS 17.0, *)
struct PCGAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: ClockInIntent(),
            phrases: [
                "Clock in with \(.applicationName)",
                "Clock me in with \(.applicationName)",
                "Clock in on \(.applicationName)",
                "\(.applicationName) clock in",
                "Start my shift in \(.applicationName)",
            ],
            shortTitle: "Clock In",
            systemImageName: "play.circle.fill")
        AppShortcut(
            intent: ClockOutIntent(),
            phrases: [
                "Clock out with \(.applicationName)",
                "Clock me out with \(.applicationName)",
                "Clock out on \(.applicationName)",
                "\(.applicationName) clock out",
                "End my shift in \(.applicationName)",
            ],
            shortTitle: "Clock Out",
            systemImageName: "stop.circle.fill")
    }
}
