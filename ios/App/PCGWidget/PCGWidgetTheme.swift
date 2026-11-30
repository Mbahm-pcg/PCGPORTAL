import SwiftUI
import WidgetKit

// Colours for every PCG widget, following how the person has set up their phone:
//  • Light or Dark appearance → a light or a dark card (PCG orange stays the accent).
//  • Tinted or Clear home screen (and the lock screen) → iOS draws the widget in one colour over the
//    wallpaper. Then everything uses .primary/.secondary, the key figures are marked
//    widgetAccentable() so they take the person's tint, and meaning never depends on colour alone
//    (▲/▼ arrows, warning icons, words like "On meal").

struct PCGTheme {
    let tinted: Bool
    let dark: Bool

    static let orange = Color(red: 1.0, green: 0.404, blue: 0.122) // #FF671F

    var text: Color { tinted ? .primary : (dark ? .white : Color(red: 0.09, green: 0.09, blue: 0.12)) }
    var muted: Color { tinted ? .secondary : (dark ? Color.white.opacity(0.6) : Color.black.opacity(0.55)) }
    var accent: Color { tinted ? .primary : Self.orange }
    var up: Color { tinted ? .primary : (dark ? Color(red: 0.2, green: 0.84, blue: 0.47) : Color(red: 0.05, green: 0.55, blue: 0.27)) }
    var down: Color { tinted ? .primary : (dark ? Color(red: 1.0, green: 0.36, blue: 0.33) : Color(red: 0.82, green: 0.18, blue: 0.15)) }
    var warn: Color { tinted ? .primary : (dark ? Color(red: 1.0, green: 0.8, blue: 0.2) : Color(red: 0.72, green: 0.47, blue: 0.0)) }
    var divider: Color { tinted ? Color.primary.opacity(0.2) : (dark ? Color.white.opacity(0.13) : Color.black.opacity(0.1)) }

    /// Neutral button (e.g. Meal, Out).
    var buttonFill: Color { tinted ? Color.primary.opacity(0.16) : (dark ? Color.white.opacity(0.12) : Color.black.opacity(0.07)) }
    var buttonText: Color { tinted ? .primary : text }
    /// The main next step (Clock in, End meal) and count badges.
    var primaryFill: Color { tinted ? Color.primary.opacity(0.28) : Self.orange }
    var primaryText: Color { tinted ? .primary : .white }
    /// Confirm clock out.
    var dangerFill: Color { tinted ? Color.primary.opacity(0.28) : down }

    /// Portal labour colours: green ≤ 22.9%, yellow 23–25.9%, red ≥ 26%.
    func labor(_ p: Double?) -> Color {
        guard let p else { return muted }
        if p >= 26 { return down }
        if p >= 23 { return warn }
        return up
    }

    @ViewBuilder var background: some View {
        if dark {
            LinearGradient(colors: [Color(red: 0.11, green: 0.11, blue: 0.15), Color(red: 0.067, green: 0.067, blue: 0.094)],
                           startPoint: .top, endPoint: .bottom)
        } else {
            LinearGradient(colors: [Color(red: 1.0, green: 0.985, blue: 0.97), Color(red: 0.96, green: 0.945, blue: 0.93)],
                           startPoint: .top, endPoint: .bottom)
        }
    }
}

private struct PCGThemeKey: EnvironmentKey {
    static let defaultValue = PCGTheme(tinted: false, dark: true)
}

extension EnvironmentValues {
    var pcgTheme: PCGTheme {
        get { self[PCGThemeKey.self] }
        set { self[PCGThemeKey.self] = newValue }
    }
}

/// Put on each widget's root view: picks the theme from the phone's settings and draws the card.
struct PCGThemed: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.widgetRenderingMode) private var renderingMode

    func body(content: Content) -> some View {
        let theme = PCGTheme(tinted: renderingMode != .fullColor, dark: colorScheme == .dark)
        content
            .environment(\.pcgTheme, theme)
            .containerBackground(for: .widget) { theme.background }
    }
}

/// A small warning mark for labour at or over the red line, so it still reads without colour.
struct LaborWarning: View {
    let pct: Double?
    var body: some View {
        if let pct, pct >= 26 {
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 8))
        }
    }
}
