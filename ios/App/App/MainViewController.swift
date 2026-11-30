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
        for strip in [topStrip, bottomStrip] {
            strip.isUserInteractionEnabled = false
            strip.backgroundColor = webView.backgroundColor
            container.addSubview(strip)
        }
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
        snapshotColor(webView, rect: topRect) { [weak self] top in
            self?.snapshotColor(webView, rect: bottomRect) { bottom in
                self?.sampling = false
                self?.apply(top: top, bottom: bottom)
            }
        }
    }

    private func snapshotColor(_ webView: WKWebView, rect: CGRect, completion: @escaping (UIColor?) -> Void) {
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
        // Only change a strip once the same colour is seen on two samples in a row. During a page
        // change the web view briefly shows its own dark background; this keeps that from flashing.
        let top = newTop.flatMap { c in pendingTop.map { Self.same($0, c) } == true ? c : nil }
        let bottom = newBottom.flatMap { c in pendingBottom.map { Self.same($0, c) } == true ? c : nil }
        pendingTop = newTop
        pendingBottom = newBottom

        if let top = top, !Self.same(topStrip.backgroundColor, top) {
            topStrip.backgroundColor = top
            // What shows behind the page while a tab is switching: the page's own colour, not black.
            webView?.isOpaque = false
            webView?.backgroundColor = top
            webView?.scrollView.backgroundColor = top
            view.backgroundColor = top // side margins in landscape
            let style: UIStatusBarStyle = Self.isLight(top) ? .darkContent : .lightContent
            if style != edgeBarStyle {
                edgeBarStyle = style
                setNeedsStatusBarAppearanceUpdate()
            }
        }
        if let bottom = bottom, !Self.same(bottomStrip.backgroundColor, bottom) {
            bottomStrip.backgroundColor = bottom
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

    private static func same(_ a: UIColor?, _ b: UIColor) -> Bool {
        guard let a = a else { return false }
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
        var r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
        a.getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        b.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return abs(r1 - r2) < 0.01 && abs(g1 - g2) < 0.01 && abs(b1 - b2) < 0.01
    }

    private static func isLight(_ color: UIColor) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        return (0.299 * r + 0.587 * g + 0.114 * b) > 0.6
    }
}
