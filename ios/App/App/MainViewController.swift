import UIKit
import WebKit
import WidgetKit
import Capacitor

/// Main screen of the PCG Portal app.
///
/// The web view is given a real frame between the status bar and the home indicator (inside a plain
/// container view), rather than scroll-view content insets: with insets, WebKit sometimes lays out
/// fixed-position elements (the portal's bottom tab bar, `position: fixed; bottom: 10px`) as if the
/// page reached under the home indicator after a page change, and the bar dropped behind the strip.
/// A real frame can't drift. This leaves two strips the page itself doesn't draw; this controller paints them with the
/// colour the page is actually showing at its top and bottom edges (read from the rendered pixels, so
/// gradients and theme changes are matched too), giving an edge-to-edge look in light and dark mode,
/// and switches the status bar text between light and dark to stay readable. The live site is unchanged.
///
/// It also keeps the home-screen sales widget signed in: when the portal holds a session token
/// (sessionStorage "pcg_portal_token", see src/portal-auth.mjs) the app swaps it for a read-only
/// widget key (Shared/PCGWidgetShared.swift). Only a deliberate Sign out removes the key — the
/// portal fires a "pcg:signout" event from its Sign out button (app.jsx handleLogout). The portal's
/// automatic timeouts (15 min in the background, 30 min idle) also drop the session token, but
/// they must NOT switch the widget off, so a token simply disappearing is ignored here.
class MainViewController: CAPBridgeViewController, WKScriptMessageHandler {
    private let topStrip = UIView()
    private let bottomStrip = UIView()
    // Side strips: on the iPhone Duo iOS puts the status bar in a column on one side (a horizontal safe
    // area inset that lasts for the whole configuration, in every fold position), so those are painted
    // from the page's own side edge too.
    // Each follows the page's colour from top to bottom (the portal's backgrounds are gradients).
    private let leadingStrip = GradientStrip()
    private let trailingStrip = GradientStrip()
    private var edgeBarStyle: UIStatusBarStyle = .lightContent
    private var sampleTimer: Timer?
    private var sampling = false
    private var lastPortalToken: String?
    private var foregroundObserver: NSObjectProtocol?

    // Reports each new portal session token, and a deliberate Sign out.
    private static let sessionWatchScript = """
    (function () {
      var post = function (m) { window.webkit.messageHandlers.pcgSession.postMessage(m); };
      var last = null;
      function check() {
        var t = null;
        try { t = sessionStorage.getItem('pcg_portal_token'); } catch (e) {}
        if (t === last) return;
        last = t;
        if (t) post({ token: t });
      }
      window.addEventListener('pcg:signout', function () { post({ signedOut: true }); });
      // The portal's Light/Dark switch plays a 0.65s ripple in the new theme's colour (app.jsx
      // spawnThemeRipple, index.html .theme-ripple). Tell the app so its edge strips change with it.
      try {
        new MutationObserver(function (list) {
          list.forEach(function (m) {
            m.addedNodes.forEach(function (n) {
              if (n.classList && n.classList.contains('theme-ripple')) {
                post({ ripple: n.style.background || getComputedStyle(n).backgroundColor });
              }
            });
          });
        }).observe(document.body, { childList: true });
      } catch (e) {}
      setInterval(check, 2000);
      check();
    })();
    """

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView else { return }
        let controller = webView.configuration.userContentController
        controller.add(self, name: "pcgSession")
        controller.addUserScript(WKUserScript(source: Self.sessionWatchScript,
                                              injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true))
        // Swap Capacitor's "the web view is the whole screen" for a container that holds the web view
        // inside the safe area plus the two colour strips around it (sized in viewDidLayoutSubviews).
        let container = UIView()
        container.backgroundColor = webView.backgroundColor
        view = container
        container.addSubview(webView)
        for strip in [topStrip, bottomStrip, leadingStrip as UIView, trailingStrip as UIView] {
            strip.isUserInteractionEnabled = false
            strip.backgroundColor = webView.backgroundColor
            container.addSubview(strip)
        }
        restoreEdgeColors()
    }

    // MARK: - Remembered edge colours
    //
    // The strips can only copy the page once it has drawn, and a colour is only taken after two matching
    // samples (so tab switches don't flash). Until then they would show the app's dark launch colour — a
    // black bar beside a light page on the iPhone Duo (user recording, 2026-11-30). So the last colours
    // the page showed are kept (in this app's own UserDefaults) and used from the very first frame.
    private static let edgeKey = "pcgEdgeColors"

    private func restoreEdgeColors() {
        guard let saved = UserDefaults.standard.dictionary(forKey: Self.edgeKey) else { return }
        if let top = (saved["top"] as? [Double]).flatMap(Self.color) {
            topStrip.backgroundColor = top
            webView?.isOpaque = false
            webView?.backgroundColor = top
            webView?.scrollView.backgroundColor = top
            view.backgroundColor = top
            edgeBarStyle = Self.isLight(top) ? .darkContent : .lightContent
        }
        if let l = (saved["leading"] as? [[Double]])?.compactMap(Self.color), !l.isEmpty { leadingStrip.colors = l }
        if let t = (saved["trailing"] as? [[Double]])?.compactMap(Self.color), !t.isEmpty { trailingStrip.colors = t }
        if statusBarOnSideAtLaunch, let first = trailingStrip.colors.first ?? leadingStrip.colors.first {
            edgeBarStyle = Self.isLight(first) ? .darkContent : .lightContent
        }
    }

    /// Before layout the safe area isn't known yet; a remembered side colour means the last run had one.
    private var statusBarOnSideAtLaunch: Bool { !trailingStrip.colors.isEmpty || !leadingStrip.colors.isEmpty }

    private func saveEdgeColors() {
        var d: [String: Any] = [:]
        if let top = topStrip.backgroundColor { d["top"] = Self.components(top) }
        if !leadingStrip.colors.isEmpty { d["leading"] = leadingStrip.colors.map(Self.components) }
        if !trailingStrip.colors.isEmpty { d["trailing"] = trailingStrip.colors.map(Self.components) }
        UserDefaults.standard.set(d, forKey: Self.edgeKey)
    }

    private static func components(_ c: UIColor) -> [Double] {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        return [Double(r), Double(g), Double(b)]
    }

    private static func color(_ v: [Double]) -> UIColor? {
        v.count == 3 ? UIColor(red: v[0], green: v[1], blue: v[2], alpha: 1) : nil
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard let webView = webView else { return }
        // The page starts below the status bar (the top strip fills that) and runs to the very bottom of
        // the screen, so the portal's bottom tab bar sits low, just above the home indicator, like a
        // native tab bar (user, 2026-11-30: "sit lower, exactly where it is right now"). No bottom strip.
        let bounds = view.bounds
        let insets = view.safeAreaInsets
        let pageFrame = CGRect(x: insets.left, y: insets.top,
                               width: bounds.width - insets.left - insets.right,
                               height: bounds.height - insets.top)
        if webView.frame != pageFrame { webView.frame = pageFrame }
        topStrip.frame = CGRect(x: 0, y: 0, width: bounds.width, height: insets.top)
        bottomStrip.isHidden = true
        // Read fresh on every layout: the insets change when the Duo folds or unfolds.
        leadingStrip.frame = CGRect(x: 0, y: 0, width: insets.left, height: bounds.height)
        trailingStrip.frame = CGRect(x: bounds.width - insets.right, y: 0, width: insets.right, height: bounds.height)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if foregroundObserver == nil {
            foregroundObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
                Task { await MainViewController.syncClock() }
            }
        }
        Task { await Self.syncClock() }
        sampleTimer?.invalidate()
        // A few times a second is enough to follow page changes, theme toggles and scrolling.
        sampleTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.sampleEdges()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        sampleTimer?.invalidate()
        sampleTimer = nil
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { edgeBarStyle }

    // MARK: - Widget key

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "pcgSession", let body = message.body as? [String: Any] else { return }
        if let css = body["ripple"] as? String, let color = Self.cssColor(css) {
            followRipple(to: color)
            return
        }
        if body["signedOut"] as? Bool == true {
            // The person tapped Sign out: switch the widgets off, and stop this device's key on the
            // server too (security review). If the phone is offline, the revoke is kept and retried the
            // next time the app opens.
            lastPortalToken = nil
            if let key = WidgetKeyStore.load() {
                WidgetKeyStore.save(key, account: WidgetKeyStore.pendingRevokeAccount)
                Task { await WidgetAPI.retryPendingRevoke() }
            }
            WidgetKeyStore.clear()
            WidgetCache.clearAll()
            WidgetCenter.shared.reloadAllTimelines()
            if #available(iOS 17.0, *) { Task { await ClockLiveActivity.endAll() } }
            return
        }
        guard let token = body["token"] as? String, !token.isEmpty else { return }
        guard token != lastPortalToken else { return }
        lastPortalToken = token
        Task { await Self.refreshWidgetKey(portalToken: token) }
    }

    private static func refreshWidgetKey(portalToken: String) async {
        do {
            let key = try await WidgetAPI.mintKey(portalToken: portalToken)
            WidgetKeyStore.save(key)
        } catch WidgetAPIError.noWidget {
            // This role has no widget (e.g. vendor, kiosk): make sure nothing stale is shown.
            WidgetKeyStore.clear()
            WidgetCache.clearAll()
        } catch {
            return // network blip: keep any existing key; the next sign-in tries again
        }
        WidgetCenter.shared.reloadAllTimelines()
        await syncClock()
    }

    /// Brings the time clock widget and the lock-screen timer in line with the portal — e.g. after a
    /// punch made on the portal's own Time Clock screen. Runs on sign-in and whenever the app comes
    /// back to the front. Not office staff → the portal says so (403) and nothing happens.
    static func syncClock() async {
        await WidgetAPI.retryPendingRevoke()
        guard let key = WidgetKeyStore.load(),
              let status = try? await WidgetAPI.fetchClock(widgetKey: key) else { return }
        WidgetCache.save(status, as: "clock")
        WidgetCenter.shared.reloadTimelines(ofKind: PCGShared.clockKind)
        if #available(iOS 17.0, *) { await ClockLiveActivity.sync(status) }
    }

    /// Reads a thin row of rendered page pixels just inside the top and bottom edges.
    private func sampleEdges() {
        guard !sampling, let webView = webView, webView.window != nil else { return }
        let bounds = webView.bounds
        guard bounds.width > 0, bounds.height > 4 else { return }
        sampling = true

        // The page now fills the web view exactly, so its edges are the web view's edges.
        let topRect = CGRect(x: 0, y: 0, width: bounds.width, height: 2)
        let bottomRect = CGRect(x: 0, y: bounds.height - 2, width: bounds.width, height: 2)
        // Side columns are only sampled when there is a side strip to paint (iPhone Duo, landscape).
        let insets = view.safeAreaInsets
        let leadingRect: CGRect? = insets.left > 0 ? CGRect(x: 0, y: 0, width: 2, height: bounds.height) : nil
        let trailingRect: CGRect? = insets.right > 0 ? CGRect(x: bounds.width - 2, y: 0, width: 2, height: bounds.height) : nil
        snapshotColor(webView, rect: topRect) { [weak self] top in
            self?.snapshotColor(webView, rect: bottomRect) { bottom in
                self?.snapshotColumn(webView, rect: leadingRect) { leading in
                    self?.snapshotColumn(webView, rect: trailingRect) { trailing in
                        self?.sampling = false
                        self?.apply(top: top, bottom: bottom)
                        self?.applySides(leading: leading, trailing: trailing)
                    }
                }
            }
        }
    }

    private func snapshotColor(_ webView: WKWebView, rect: CGRect?, completion: @escaping (UIColor?) -> Void) {
        guard let rect else { completion(nil); return }
        let config = WKSnapshotConfiguration()
        config.rect = rect
        config.snapshotWidth = 40
        config.afterScreenUpdates = false
        webView.takeSnapshot(with: config) { image, _ in
            completion(image.flatMap(Self.averageColor))
        }
    }

    private var pendingTop: UIColor?
    private var pendingBottom: UIColor?

    private func apply(top newTop: UIColor?, bottom newBottom: UIColor?) {
        if rippleRunning { return }
        // Only change a strip once the same colour is seen on two samples in a row. During a page
        // change the web view briefly shows its own dark background; this keeps that from flashing.
        // "Same" allows a little drift: the sign-in page's background moves slowly all the time.
        let top = newTop.flatMap { c in pendingTop.map { Self.same($0, c, tolerance: Self.drift) } == true ? c : nil }
        let bottom = newBottom.flatMap { c in pendingBottom.map { Self.same($0, c, tolerance: Self.drift) } == true ? c : nil }
        pendingTop = newTop
        pendingBottom = newBottom

        if let top = top, !Self.same(topStrip.backgroundColor, top, tolerance: 0.02) {
            topStrip.backgroundColor = top
            // What shows behind the page while a tab is switching: the page's own colour, not black.
            webView?.isOpaque = false
            webView?.backgroundColor = top
            webView?.scrollView.backgroundColor = top
            view.backgroundColor = top
            if !statusBarOnSide { updateStatusBarStyle(for: top) }
            saveEdgeColors()
        }
        if let bottom = bottom, !Self.same(bottomStrip.backgroundColor, bottom) {
            bottomStrip.backgroundColor = bottom
        }
    }

    /// A full-height column of the page, as a few colours from top to bottom. The image is kept 1 point
    /// wide: the snapshot keeps the rect's proportions, so a wider one would be thousands of pixels tall.
    private func snapshotColumn(_ webView: WKWebView, rect: CGRect?, completion: @escaping ([UIColor]?) -> Void) {
        guard let rect else { completion(nil); return }
        let config = WKSnapshotConfiguration()
        config.rect = rect
        config.snapshotWidth = 1
        config.afterScreenUpdates = false
        webView.takeSnapshot(with: config) { image, _ in
            completion(image.flatMap { Self.bandColors($0, bands: GradientStrip.bands) })
        }
    }

    private var pendingLeading: [UIColor]?
    private var pendingTrailing: [UIColor]?

    /// The status bar sits in a side column (iPhone Duo) when a side inset is bigger than the top one.
    private var statusBarOnSide: Bool {
        let i = view.safeAreaInsets
        return max(i.left, i.right) > i.top
    }

    private func applySides(leading newLeading: [UIColor]?, trailing newTrailing: [UIColor]?) {
        if rippleRunning { return }
        // Same two-samples-in-a-row rule as the top strip, so a page change doesn't flash. Each of the
        // 12 bands may drift a little between samples (moving background) without blocking the update —
        // with an exact match the column could stay on the old theme (user recording, 2026-11-30).
        let leading = newLeading.flatMap { c in pendingLeading.map { Self.same($0, c, tolerance: Self.drift) } == true ? c : nil }
        let trailing = newTrailing.flatMap { c in pendingTrailing.map { Self.same($0, c, tolerance: Self.drift) } == true ? c : nil }
        pendingLeading = newLeading
        pendingTrailing = newTrailing
        var changed = false
        if let leading, !Self.same(leadingStrip.colors, leading, tolerance: 0.02) { leadingStrip.colors = leading; changed = true }
        if let trailing, !Self.same(trailingStrip.colors, trailing, tolerance: 0.02) { trailingStrip.colors = trailing; changed = true }
        if changed { saveEdgeColors() }
        // Keep the clock and battery readable against whichever side column holds them (they sit at the
        // top of the column, so the column's top colour decides).
        if statusBarOnSide {
            let i = view.safeAreaInsets
            let column = i.right >= i.left ? trailingStrip : leadingStrip
            if let color = column.colors.first { updateStatusBarStyle(for: color) }
        } else if let top = topStrip.backgroundColor {
            updateStatusBarStyle(for: top)
        }
    }

    private static func same(_ a: [UIColor], _ b: [UIColor], tolerance: CGFloat = 0.01) -> Bool {
        a.count == b.count && zip(a, b).allSatisfy { same($0, $1, tolerance: tolerance) }
    }

    /// How far two samples may differ and still count as "the page has settled".
    private static let drift: CGFloat = 0.04

    // MARK: - Theme switch

    private var rippleEndsAt = Date.distantPast
    private var rippleRunning: Bool { Date() < rippleEndsAt }

    /// Fades every strip to the new theme's colour over the same 0.65s as the portal's ripple, instead of
    /// waiting for the page to settle and then jumping. Normal sampling takes over again afterwards and
    /// corrects to the exact page colour.
    private func followRipple(to color: UIColor) {
        let duration: TimeInterval = 0.65
        rippleEndsAt = Date().addingTimeInterval(duration + 0.1)
        pendingTop = nil; pendingBottom = nil; pendingLeading = nil; pendingTrailing = nil
        webView?.isOpaque = false
        webView?.backgroundColor = color
        webView?.scrollView.backgroundColor = color
        UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState]) {
            self.topStrip.backgroundColor = color
            self.view.backgroundColor = color
        }
        for strip in [leadingStrip, trailingStrip] where !strip.colors.isEmpty {
            strip.fade(to: Array(repeating: color, count: GradientStrip.bands), duration: duration)
        }
        updateStatusBarStyle(for: color)
    }

    /// "rgb(15, 15, 15)" or "#f0ede8" → UIColor.
    private static func cssColor(_ css: String) -> UIColor? {
        let s = css.trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("#"), s.count == 7, let v = Int(s.dropFirst(), radix: 16) {
            return UIColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255,
                           blue: CGFloat(v & 255) / 255, alpha: 1)
        }
        let nums = s.split(whereSeparator: { !"0123456789.".contains($0) }).compactMap { Double($0) }
        guard s.hasPrefix("rgb"), nums.count >= 3 else { return nil }
        return UIColor(red: nums[0] / 255, green: nums[1] / 255, blue: nums[2] / 255, alpha: 1)
    }

    /// Averages an image into `bands` horizontal bands, top to bottom.
    private static func bandColors(_ image: UIImage, bands: Int) -> [UIColor]? {
        guard let cg = image.cgImage, bands > 0 else { return nil }
        var pixels = [UInt8](repeating: 0, count: 4 * bands)
        guard let ctx = CGContext(data: &pixels, width: 1, height: bands, bitsPerComponent: 8, bytesPerRow: 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.interpolationQuality = .medium
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: bands))
        // Bitmap row 0 is the top of the image.
        return (0..<bands).map { i in
            UIColor(red: CGFloat(pixels[i * 4]) / 255, green: CGFloat(pixels[i * 4 + 1]) / 255,
                    blue: CGFloat(pixels[i * 4 + 2]) / 255, alpha: 1)
        }
    }

    private func updateStatusBarStyle(for color: UIColor) {
        let style: UIStatusBarStyle = Self.isLight(color) ? .darkContent : .lightContent
        if style != edgeBarStyle {
            edgeBarStyle = style
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    /// Average colour of an image, computed by drawing it into a single pixel.
    private static func averageColor(_ image: UIImage) -> UIColor? {
        guard let cg = image.cgImage else { return nil }
        var pixel = [UInt8](repeating: 0, count: 4)
        guard let ctx = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.interpolationQuality = .medium
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return UIColor(red: CGFloat(pixel[0]) / 255, green: CGFloat(pixel[1]) / 255,
                       blue: CGFloat(pixel[2]) / 255, alpha: 1)
    }

    private static func same(_ a: UIColor?, _ b: UIColor, tolerance: CGFloat = 0.01) -> Bool {
        guard let a = a else { return false }
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
        var r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
        a.getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        b.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return abs(r1 - r2) < tolerance && abs(g1 - g2) < tolerance && abs(b1 - b2) < tolerance
    }

    private static func isLight(_ color: UIColor) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        return (0.299 * r + 0.587 * g + 0.114 * b) > 0.6
    }
}

/// A side strip painted as a top-to-bottom gradient of the page colours next to it.
final class GradientStrip: UIView {
    static let bands = 12
    override class var layerClass: AnyClass { CAGradientLayer.self }
    private var gradient: CAGradientLayer { layer as! CAGradientLayer }

    var colors: [UIColor] = [] {
        didSet {
            CATransaction.begin()
            CATransaction.setDisableActions(true) // no fade: follow the page at once, like the top strip
            gradient.colors = colors.map(\.cgColor)
            CATransaction.commit()
        }
    }

    override var backgroundColor: UIColor? {
        didSet { if colors.isEmpty, let c = backgroundColor { gradient.colors = [c.cgColor, c.cgColor] } }
    }

    /// Cross-fades to new colours (theme switch).
    func fade(to newColors: [UIColor], duration: TimeInterval) {
        let anim = CABasicAnimation(keyPath: "colors")
        anim.fromValue = gradient.presentation()?.colors ?? gradient.colors
        anim.toValue = newColors.map(\.cgColor)
        anim.duration = duration
        anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        colors = newColors
        gradient.add(anim, forKey: "fade")
    }
}
