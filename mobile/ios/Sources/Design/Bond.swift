import SwiftUI

/// Axis along which a `#7 bond` connects a fixed source and a moving target.
enum BondAxis: String, CaseIterable, Sendable {
    case x
    case y
}

/// Hysteresis state of a single-axis bond.
enum BondState: String, Equatable, Sendable {
    case approach
    case bonded
    case detached
}

enum BondError: Error, Equatable, CustomStringConvertible {
    case invalidDistance(Double)
    case invalidDockConfig(String)
    case invalidStateConfig(String)
    case invalidGap(Double)
    case invalidScale(Double)
    case invalidControlGeometry(String)

    var description: String {
        switch self {
        case .invalidDistance(let d): return "Dock distance must be finite (got \(d))"
        case .invalidDockConfig(let reason): return "Invalid dock radii config: \(reason)"
        case .invalidStateConfig(let reason): return "Invalid bond state config: \(reason)"
        case .invalidGap(let gap): return "Bond gap must be finite (got \(gap))"
        case .invalidScale(let dpr): return "Display scale must be finite and > 0 (got \(dpr))"
        case .invalidControlGeometry(let reason): return "Invalid bond control geometry: \(reason)"
        }
    }
}

struct DockRadiiConfig: Equatable, Sendable {
    static let defaultSplit: Double = 0.48

    var D: Double
    var s: Double
    var rInMax: Double
    var rOutMax: Double

    init(D: Double, s: Double = Self.defaultSplit, rInMax: Double, rOutMax: Double) {
        self.D = D
        self.s = s
        self.rInMax = rInMax
        self.rOutMax = rOutMax
    }
}

struct DockRadii: Equatable, Sendable {
    let rIn: Double
    let rOut: Double
}

struct BondStateConfig: Equatable, Sendable {
    static let defaultBondGap: Double = 0

    var gBond: Double
    var gBreak: Double

    init(gBond: Double = Self.defaultBondGap, gBreak: Double) {
        self.gBond = gBond
        self.gBreak = gBreak
    }
}

struct BondSnapshot: Equatable, Sendable {
    let state: BondState
    let progress: Double
}

/// Complete `#7 bond` parameter set derived from Night Flight control geometry.
struct BondConfig: Equatable, Sendable {
    var D: Double
    var s: Double
    var rInMax: Double
    var rOutMax: Double
    var gBond: Double
    var gBreak: Double

    var dockConfig: DockRadiiConfig {
        DockRadiiConfig(D: D, s: s, rInMax: rInMax, rOutMax: rOutMax)
    }

    var stateConfig: BondStateConfig {
        BondStateConfig(gBond: gBond, gBreak: gBreak)
    }

    /// Derive bond geometry from control dimensions rather than hard-coded pixel literals.
    static func fromControl(hitSize: CGFloat, cornerRadius: CGFloat) throws -> BondConfig {
        let hit = Double(hitSize)
        let radius = Double(cornerRadius)
        guard hit.isFinite, hit > 0 else {
            throw BondError.invalidControlGeometry("hitSize must be finite and > 0 (got \(hit))")
        }
        guard radius.isFinite, radius >= 0 else {
            throw BondError.invalidControlGeometry("cornerRadius must be finite and >= 0 (got \(radius))")
        }
        let effectiveRadius = min(radius, hit / 2)
        return BondConfig(
            D: hit * 0.8,
            s: DockRadiiConfig.defaultSplit,
            rInMax: effectiveRadius * 0.75,
            rOutMax: effectiveRadius * 0.65,
            gBond: BondStateConfig.defaultBondGap,
            gBreak: hit * 0.55
        )
    }

    /// Default configuration derived from `NightFlight.hitTarget` for an icon circle.
    static var nightFlightCircle: BondConfig {
        // NightFlight.hitTarget (44) and half-hit radius (22) are positive constants.
        try! fromControl(hitSize: NightFlight.hitTarget, cornerRadius: NightFlight.hitTarget / 2)
    }
}

enum BondMath {
    static func clamp(_ value: Double, _ minVal: Double, _ maxVal: Double) -> Double {
        min(maxVal, max(minVal, value))
    }

    static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
        let u = clamp((x - edge0) / (edge1 - edge0), 0, 1)
        return u * u * (3 - 2 * u)
    }

    /// Compute concave inner fillet (`rIn`) and outer corner (`rOut`) radii.
    /// Semantics match `computeDockRadii` in `src/motion/primitives/bond.ts`.
    static func computeDockRadii(d: Double, config: DockRadiiConfig) throws -> DockRadii {
        guard d.isFinite else { throw BondError.invalidDistance(d) }
        guard config.D.isFinite, config.D > 0 else {
            throw BondError.invalidDockConfig("D must be finite and > 0 (got \(config.D))")
        }
        guard config.s.isFinite, config.s > 0, config.s < 1 else {
            throw BondError.invalidDockConfig("s must be finite and in (0, 1) (got \(config.s))")
        }
        guard config.rInMax.isFinite, config.rInMax >= 0 else {
            throw BondError.invalidDockConfig("rInMax must be finite and >= 0 (got \(config.rInMax))")
        }
        guard config.rOutMax.isFinite, config.rOutMax >= 0 else {
            throw BondError.invalidDockConfig("rOutMax must be finite and >= 0 (got \(config.rOutMax))")
        }

        let t = clamp(d / config.D, 0, 1)
        if t < config.s {
            return DockRadii(rIn: config.rInMax * (1 - smoothstep(0, config.s, t)), rOut: 0)
        }
        return DockRadii(rIn: 0, rOut: config.rOutMax * smoothstep(config.s, 1, t))
    }

    /// Pixel-snapped contact overlap `ceil(1.8 * dpr) / dpr`.
    static func computeContactOverlap(dpr: Double) throws -> Double {
        guard dpr.isFinite, dpr > 0 else { throw BondError.invalidScale(dpr) }
        return ceil(1.8 * dpr) / dpr
    }

    /// Edge-to-edge gap between two rectangles along a single axis (negative when overlapping).
    static func computeGap(source: CGRect, target: CGRect, axis: BondAxis) -> CGFloat {
        switch axis {
        case .x:
            return target.midX >= source.midX
                ? target.minX - source.maxX
                : source.minX - target.maxX
        case .y:
            return target.midY >= source.midY
                ? target.minY - source.maxY
                : source.minY - target.maxY
        }
    }

    static func stepState(current: BondState, gap: Double, config: BondStateConfig) throws -> BondSnapshot {
        guard config.gBond.isFinite else {
            throw BondError.invalidStateConfig("gBond must be finite (got \(config.gBond))")
        }
        guard config.gBreak.isFinite, config.gBreak > 0, config.gBreak > config.gBond else {
            throw BondError.invalidStateConfig("gBreak must be finite, > 0, and > gBond (got \(config.gBreak))")
        }
        guard gap.isFinite else { throw BondError.invalidGap(gap) }

        if current == .bonded {
            if gap >= config.gBreak {
                return BondSnapshot(state: .detached, progress: 0)
            }
            return BondSnapshot(state: .bonded, progress: clamp(gap / config.gBreak, 0, 1))
        }
        if gap <= config.gBond {
            return BondSnapshot(state: .bonded, progress: clamp(gap / config.gBreak, 0, 1))
        }
        return BondSnapshot(state: current, progress: 0)
    }
}

/// Single-axis bond hysteresis state machine matching `createBondStateMachine` in TS.
struct BondStateMachine: Equatable, Sendable {
    private(set) var config: BondStateConfig
    private(set) var state: BondState = .approach
    private(set) var progress: Double = 0

    init(config: BondStateConfig) throws {
        try Self.validate(config)
        self.config = config
    }

    private static func validate(_ config: BondStateConfig) throws {
        guard config.gBond.isFinite else {
            throw BondError.invalidStateConfig("gBond must be finite (got \(config.gBond))")
        }
        guard config.gBreak.isFinite, config.gBreak > 0, config.gBreak > config.gBond else {
            throw BondError.invalidStateConfig("gBreak must be finite, > 0, and > gBond (got \(config.gBreak))")
        }
    }

    var snapshot: BondSnapshot {
        BondSnapshot(state: state, progress: progress)
    }

    /// Update gBond/gBreak thresholds while preserving the current hysteresis state.
    mutating func updateConfig(_ nextConfig: BondStateConfig) throws {
        try Self.validate(nextConfig)
        config = nextConfig
    }

    @discardableResult
    mutating func update(gap: Double) throws -> BondSnapshot {
        let next = try BondMath.stepState(current: state, gap: gap, config: config)
        state = next.state
        progress = next.progress
        return next
    }

    @discardableResult
    mutating func cancel() -> BondSnapshot {
        state = .detached
        progress = 0
        return snapshot
    }
}

struct BondCubicSegment: Equatable, Sendable {
    let p0: CGPoint
    let c1: CGPoint
    let c2: CGPoint
    let p3: CGPoint

    var midpoint: CGPoint {
        CGPoint(
            x: 0.125 * p0.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p3.x,
            y: 0.125 * p0.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p3.y
        )
    }
}

struct BondNeckGeometry: Equatable, Sendable {
    let top: BondCubicSegment
    let bottom: BondCubicSegment
    let axis: BondAxis

    var waistWidth: CGFloat {
        switch axis {
        case .x: return abs(bottom.midpoint.y - top.midpoint.y)
        case .y: return abs(bottom.midpoint.x - top.midpoint.x)
        }
    }

    var waistCenter: CGPoint {
        CGPoint(
            x: (top.midpoint.x + bottom.midpoint.x) / 2,
            y: (top.midpoint.y + bottom.midpoint.y) / 2
        )
    }
}

/// Single merged outline (when bonded) or two separate rounded rects (when detached/approaching).
/// Conforms to `InsettableShape` and animates stretch `progress` via `animatableData` so SwiftUI
/// can drive release transitions with `NightFlight.gentle`.
struct BondShape: InsettableShape {
    var source: CGRect
    var target: CGRect
    var axis: BondAxis
    var bonded: Bool
    var progress: CGFloat
    var sourceRadius: CGFloat
    var targetRadius: CGFloat
    var dockRadii: DockRadii?
    /// Optional dock config evaluated dynamically from `progress * travelSpan` during animation.
    var dockConfig: DockRadiiConfig?
    var displayScale: CGFloat
    /// Optional travel span paired with `progress`: when set, `target` shifts from its
    /// contact position along `axis` by `progress * travelSpan` so animating `progress`
    /// with `NightFlight.gentle` animates both the orb and the neck in lockstep.
    var travelSpan: CGFloat?
    var travelDirection: CGFloat
    var insetAmount: CGFloat

    init(
        source: CGRect,
        target: CGRect,
        axis: BondAxis,
        bonded: Bool,
        progress: CGFloat,
        sourceRadius: CGFloat,
        targetRadius: CGFloat,
        dockRadii: DockRadii? = nil,
        dockConfig: DockRadiiConfig? = nil,
        displayScale: CGFloat = 2,
        travelSpan: CGFloat? = nil,
        travelDirection: CGFloat = 1,
        insetAmount: CGFloat = 0
    ) {
        self.source = source
        self.target = target
        self.axis = axis
        self.bonded = bonded
        self.progress = progress
        self.sourceRadius = sourceRadius
        self.targetRadius = targetRadius
        self.dockRadii = dockRadii
        self.dockConfig = dockConfig
        self.displayScale = displayScale
        self.travelSpan = travelSpan
        self.travelDirection = travelDirection
        self.insetAmount = insetAmount
    }

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func inset(by amount: CGFloat) -> BondShape {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    func path(in _: CGRect) -> Path {
        let resolvedTarget = resolvedTargetRect()
        let insetSource = insetRect(source, by: insetAmount)
        let insetTarget = insetRect(resolvedTarget, by: insetAmount)
        let rA = max(0, sourceRadius - insetAmount)
        let rB = max(0, targetRadius - insetAmount)
        let effectiveDock = resolvedDockRadii(insetBy: insetAmount)

        guard insetSource.width > 0, insetSource.height > 0,
              insetTarget.width > 0, insetTarget.height > 0 else {
            return Path()
        }

        if !bonded {
            return BondPathBuilder.unbondedPath(
                source: insetSource,
                target: insetTarget,
                axis: axis,
                sourceRadius: Double(rA),
                targetRadius: Double(rB),
                dockRadii: effectiveDock
            )
        }

        let safeScale = displayScale.isFinite && displayScale > 0 ? Double(displayScale) : 2.0
        let overlap = (try? BondMath.computeContactOverlap(dpr: safeScale)) ?? 2.0
        return BondPathBuilder.build(
            source: insetSource,
            target: insetTarget,
            axis: axis,
            progress: Double(progress),
            sourceRadius: Double(rA),
            targetRadius: Double(rB),
            dockRadii: effectiveDock,
            overlap: overlap
        ).path
    }

    /// Expose the two neck cubic Bézier segments used by `path(in:)` when bonded.
    func neckGeometry() -> BondNeckGeometry? {
        guard bonded else { return nil }
        let resolvedTarget = resolvedTargetRect()
        let insetSource = insetRect(source, by: insetAmount)
        let insetTarget = insetRect(resolvedTarget, by: insetAmount)
        let rA = max(0, sourceRadius - insetAmount)
        let rB = max(0, targetRadius - insetAmount)
        let effectiveDock = resolvedDockRadii(insetBy: insetAmount)
        guard insetSource.width > 0, insetSource.height > 0,
              insetTarget.width > 0, insetTarget.height > 0 else {
            return nil
        }
        let safeScale = displayScale.isFinite && displayScale > 0 ? Double(displayScale) : 2.0
        let overlap = (try? BondMath.computeContactOverlap(dpr: safeScale)) ?? 2.0
        return BondPathBuilder.build(
            source: insetSource,
            target: insetTarget,
            axis: axis,
            progress: Double(progress),
            sourceRadius: Double(rA),
            targetRadius: Double(rB),
            dockRadii: effectiveDock,
            overlap: overlap
        ).neck
    }

    private func resolvedTargetRect() -> CGRect {
        guard let span = travelSpan else { return target }
        let delta = progress * span * (travelDirection >= 0 ? 1 : -1)
        switch axis {
        case .x: return target.offsetBy(dx: delta, dy: 0)
        case .y: return target.offsetBy(dx: 0, dy: delta)
        }
    }

    private func resolvedDockRadii(insetBy amount: CGFloat) -> DockRadii? {
        let base: DockRadii?
        if let span = travelSpan, let cfg = dockConfig {
            let d = Double(progress * span)
            base = (try? BondMath.computeDockRadii(d: d, config: cfg)) ?? dockRadii
        } else {
            base = dockRadii
        }
        guard let base else { return nil }
        let inset = Double(amount)
        return DockRadii(
            rIn: base.rIn > 0 ? max(0, base.rIn - inset) : 0,
            rOut: base.rOut > 0 ? max(0, base.rOut - inset) : 0
        )
    }

    private func insetRect(_ rect: CGRect, by amount: CGFloat) -> CGRect {
        let maxDx = rect.width / 2
        let maxDy = rect.height / 2
        let dx = min(maxDx, amount)
        let dy = min(maxDy, amount)
        return rect.insetBy(dx: dx, dy: dy)
    }
}

/// Single-surface Night Flight glass rendering for `BondShape`:
/// one `.ultraThinMaterial` fill (or opaque `NightFlight.background` under Reduce Transparency /
/// Increase Contrast) plus one hairline stroke. Never switches to opaque under default accessibility.
struct BondGlassSurface: View {
    let shape: BondShape
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        let solid = contrast == .increased || reduceTransparency
        ZStack {
            if solid {
                shape.fill(NightFlight.background)
            } else {
                shape.fill(.ultraThinMaterial)
            }
            shape.strokeBorder(
                contrast == .increased ? NightFlight.strokeHighContrast : NightFlight.stroke,
                lineWidth: contrast == .increased ? 1.5 : 1
            )
        }
        .allowsHitTesting(false)
    }
}

// MARK: - Canonical Single-Axis Merged Path Builder

private enum BondPathBuilder {
    struct CanonicalRect {
        let u0: Double
        let u1: Double
        let v0: Double
        let v1: Double
        var w: Double { u1 - u0 }
        var h: Double { v1 - v0 }
    }

    struct UVPoint {
        let u: Double
        let v: Double
    }

    struct Attach {
        let u: Double
        let v: Double
        let tu: Double
        let tv: Double
        let onArc: Bool
    }

    struct HalfNeck {
        let start: Attach
        let end: Attach
        let c1: UVPoint
        let c2: UVPoint
    }

    enum EnvelopePiece {
        case line(id: Int, uStart: Double, uEnd: Double, v: Double)
        case arc(id: Int, uStart: Double, uEnd: Double, cx: Double, cy: Double, r: Double, sign: Double)

        var id: Int {
            switch self {
            case .line(let id, _, _, _), .arc(let id, _, _, _, _, _, _): return id
            }
        }

        var uStart: Double {
            switch self {
            case .line(_, let uStart, _, _), .arc(_, let uStart, _, _, _, _, _): return uStart
            }
        }

        var uEnd: Double {
            switch self {
            case .line(_, _, let uEnd, _), .arc(_, _, let uEnd, _, _, _, _): return uEnd
            }
        }

        func eval(at u: Double) -> Double {
            switch self {
            case .line(_, _, _, let v):
                return v
            case .arc(_, _, _, let cx, let cy, let r, let sign):
                let dx = BondMath.clamp(u - cx, -r, r)
                let dy = sqrt(max(0, r * r - dx * dx))
                return cy + sign * dy
            }
        }
    }

    struct EnvelopeRun {
        var u0: Double
        var u1: Double
        let piece: EnvelopePiece
    }

    struct Transform {
        let axis: BondAxis
        let dir: Int

        func toCanonical(_ x: Double, _ y: Double) -> UVPoint {
            switch axis {
            case .x: return dir == 1 ? UVPoint(u: x, v: y) : UVPoint(u: -x, v: -y)
            case .y: return dir == 1 ? UVPoint(u: y, v: -x) : UVPoint(u: -y, v: x)
            }
        }

        func fromCanonical(_ u: Double, _ v: Double) -> CGPoint {
            switch axis {
            case .x: return dir == 1 ? CGPoint(x: u, y: v) : CGPoint(x: -u, y: -v)
            case .y: return dir == 1 ? CGPoint(x: -v, y: u) : CGPoint(x: v, y: -u)
            }
        }

        func rectToCanonical(_ rect: CGRect) -> CanonicalRect {
            let a = toCanonical(Double(rect.minX), Double(rect.minY))
            let b = toCanonical(Double(rect.maxX), Double(rect.maxY))
            return CanonicalRect(
                u0: min(a.u, b.u),
                u1: max(a.u, b.u),
                v0: min(a.v, b.v),
                v1: max(a.v, b.v)
            )
        }
    }

    static func topAttachSource(_ rect: CanonicalRect, rFace: Double, v: Double) -> Attach {
        if rFace > 1e-4 && v < rect.v0 + rFace - 1e-6 {
            let cosT = BondMath.clamp(1 - (v - rect.v0) / rFace, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u1 - rFace + rFace * sinT, v: v, tu: cosT, tv: sinT, onArc: true)
        }
        return Attach(u: rect.u1, v: v, tu: 0, tv: 1, onArc: false)
    }

    static func topAttachTarget(_ rect: CanonicalRect, rFace: Double, v: Double) -> Attach {
        if rFace > 1e-4 && v < rect.v0 + rFace - 1e-6 {
            let cosT = BondMath.clamp(1 - (v - rect.v0) / rFace, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u0 + rFace - rFace * sinT, v: v, tu: cosT, tv: -sinT, onArc: true)
        }
        return Attach(u: rect.u0, v: v, tu: 0, tv: -1, onArc: false)
    }

    static func bottomAttachTarget(_ rect: CanonicalRect, rFace: Double, v: Double) -> Attach {
        if rFace > 1e-4 && v > rect.v1 - rFace + 1e-6 {
            let cosT = BondMath.clamp(1 - (rect.v1 - v) / rFace, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u0 + rFace - rFace * sinT, v: v, tu: -cosT, tv: -sinT, onArc: true)
        }
        return Attach(u: rect.u0, v: v, tu: 0, tv: -1, onArc: false)
    }

    static func bottomAttachSource(_ rect: CanonicalRect, rFace: Double, v: Double) -> Attach {
        if rFace > 1e-4 && v > rect.v1 - rFace + 1e-6 {
            let cosT = BondMath.clamp(1 - (rect.v1 - v) / rFace, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u1 - rFace + rFace * sinT, v: v, tu: -cosT, tv: sinT, onArc: true)
        }
        return Attach(u: rect.u1, v: v, tu: 0, tv: 1, onArc: false)
    }

    static func solveHalfNeckTop(
        source: CanonicalRect, rAFace: Double,
        target: CanonicalRect, rBFace: Double,
        vMin: Double, cv: Double, wHalf: Double,
        p: Double, rIn: Double, overlap: Double
    ) -> HalfNeck? {
        let vWaist = cv - wHalf
        let maxReach = 3.5 * wHalf
        let minBelowWaist = 0.12 * wHalf
        let lambda = 0.24 + 0.52 * p

        func initialV(_ rect: CanonicalRect, _ rFace: Double) -> Double {
            let loEdge = rect.v0 + max(1e-3, rFace * 0.015)
            let hiBound = max(loEdge, vWaist - minBelowWaist)
            let hullFloor = max(loEdge, cv - maxReach)
            let lo = min(hullFloor, hiBound)
            if rect.v0 + rFace < vMin - 0.5 {
                let availableFlare = max(0, vMin - (rect.v0 + rFace))
                let wallFlare = min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p))
                let flared = vMin - wallFlare
                let stretched = vMin + 0.65 * max(0, vWaist - vMin)
                return BondMath.clamp(flared + (stretched - flared) * p, lo, hiBound)
            }
            return BondMath.clamp(rect.v0 + lambda * max(0, vWaist - rect.v0), lo, hiBound)
        }

        var a = topAttachSource(source, rFace: rAFace, v: initialV(source, rAFace))
        var b = topAttachTarget(target, rFace: rBFace, v: initialV(target, rBFace))

        if a.u >= b.u - 1e-3 {
            if a.onArc { a = topAttachSource(source, rFace: rAFace, v: source.v0 + max(1e-3, rAFace * 0.02)) }
            if b.onArc { b = topAttachTarget(target, rFace: rBFace, v: target.v0 + max(1e-3, rBFace * 0.02)) }
        }

        var du = b.u - a.u
        guard du > 1e-3 else { return nil }

        func refine(initial: Attach, rect: CanonicalRect, rFace: Double, isSource: Bool, otherU: Double) -> Attach {
            guard initial.onArc else { return initial }
            let eval: (Double) -> Attach = {
                isSource ? topAttachSource(rect, rFace: rFace, v: $0) : topAttachTarget(rect, rFace: rFace, v: $0)
            }
            let k = (4.0 / 3.0) * max(0, vWaist - initial.v) / max(1e-4, abs(initial.tv))
            let span = max(1e-3, isSource ? otherU - initial.u : initial.u - otherU)
            if k * initial.tu <= 0.48 * span { return initial }
            var lo = initial.v
            var hi = max(initial.v, min(rect.v0 + rFace, vWaist - 0.02 * wHalf))
            for _ in 0..<10 {
                let mid = (lo + hi) / 2
                let cand = eval(mid)
                let candK = (4.0 / 3.0) * max(0, vWaist - mid) / max(1e-4, abs(cand.tv))
                let candSpan = max(1e-3, isSource ? otherU - cand.u : cand.u - otherU)
                if candK * cand.tu > 0.48 * candSpan { lo = mid } else { hi = mid }
            }
            return eval(hi)
        }

        a = refine(initial: a, rect: source, rFace: rAFace, isSource: true, otherU: b.u)
        b = refine(initial: b, rect: target, rFace: rBFace, isSource: false, otherU: a.u)
        du = b.u - a.u
        guard du > 1e-3 else { return nil }

        // Control handles lie strictly on the exact boundary tangent ray (arc or vertical wall),
        // guaranteeing G1 tangent continuity at both endpoints while hitting v(0.5) = vWaist.
        let kA = (4.0 / 3.0) * max(0, vWaist - a.v) / max(1e-4, abs(a.tv))
        let kB = (4.0 / 3.0) * max(0, vWaist - b.v) / max(1e-4, abs(b.tv))
        return HalfNeck(
            start: a,
            end: b,
            c1: UVPoint(u: a.u + kA * a.tu, v: a.v + kA * a.tv),
            c2: UVPoint(u: b.u - kB * b.tu, v: b.v - kB * b.tv)
        )
    }

    static func solveHalfNeckBottom(
        source: CanonicalRect, rAFace: Double,
        target: CanonicalRect, rBFace: Double,
        vMax: Double, cv: Double, wHalf: Double,
        p: Double, rIn: Double, overlap: Double
    ) -> HalfNeck? {
        let vWaist = cv + wHalf
        let maxReach = 3.5 * wHalf
        let minAboveWaist = 0.12 * wHalf
        let lambda = 0.24 + 0.52 * p

        func initialV(_ rect: CanonicalRect, _ rFace: Double) -> Double {
            let hiEdge = rect.v1 - max(1e-3, rFace * 0.015)
            let loBound = min(hiEdge, vWaist + minAboveWaist)
            let hullCeil = min(hiEdge, cv + maxReach)
            let hi = max(hullCeil, loBound)
            if rect.v1 - rFace > vMax + 0.5 {
                let availableFlare = max(0, (rect.v1 - rFace) - vMax)
                let wallFlare = min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p))
                let flared = vMax + wallFlare
                let stretched = vMax - 0.65 * max(0, vMax - vWaist)
                return BondMath.clamp(flared + (stretched - flared) * p, loBound, hi)
            }
            return BondMath.clamp(rect.v1 - lambda * max(0, rect.v1 - vWaist), loBound, hi)
        }

        var b = bottomAttachTarget(target, rFace: rBFace, v: initialV(target, rBFace))
        var a = bottomAttachSource(source, rFace: rAFace, v: initialV(source, rAFace))

        if a.u >= b.u - 1e-3 {
            if a.onArc { a = bottomAttachSource(source, rFace: rAFace, v: source.v1 - max(1e-3, rAFace * 0.02)) }
            if b.onArc { b = bottomAttachTarget(target, rFace: rBFace, v: target.v1 - max(1e-3, rBFace * 0.02)) }
        }

        var du = b.u - a.u
        guard du > 1e-3 else { return nil }

        func refine(initial: Attach, rect: CanonicalRect, rFace: Double, isSource: Bool, otherU: Double) -> Attach {
            guard initial.onArc else { return initial }
            let eval: (Double) -> Attach = {
                isSource ? bottomAttachSource(rect, rFace: rFace, v: $0) : bottomAttachTarget(rect, rFace: rFace, v: $0)
            }
            let k = (4.0 / 3.0) * max(0, initial.v - vWaist) / max(1e-4, abs(initial.tv))
            let span = max(1e-3, isSource ? otherU - initial.u : initial.u - otherU)
            if k * abs(initial.tu) <= 0.48 * span { return initial }
            var hi = initial.v
            var lo = min(initial.v, max(rect.v1 - rFace, vWaist + 0.02 * wHalf))
            for _ in 0..<10 {
                let mid = (lo + hi) / 2
                let cand = eval(mid)
                let candK = (4.0 / 3.0) * max(0, mid - vWaist) / max(1e-4, abs(cand.tv))
                let candSpan = max(1e-3, isSource ? otherU - cand.u : cand.u - otherU)
                if candK * abs(cand.tu) > 0.48 * candSpan { hi = mid } else { lo = mid }
            }
            return eval(lo)
        }

        b = refine(initial: b, rect: target, rFace: rBFace, isSource: false, otherU: a.u)
        a = refine(initial: a, rect: source, rFace: rAFace, isSource: true, otherU: b.u)
        du = b.u - a.u
        guard du > 1e-3 else { return nil }

        let kB = (4.0 / 3.0) * max(0, b.v - vWaist) / max(1e-4, abs(b.tv))
        let kA = (4.0 / 3.0) * max(0, a.v - vWaist) / max(1e-4, abs(a.tv))
        return HalfNeck(
            start: b,
            end: a,
            c1: UVPoint(u: b.u + kB * b.tu, v: b.v + kB * b.tv),
            c2: UVPoint(u: a.u - kA * a.tu, v: a.v - kA * a.tv)
        )
    }

    static func addSmallClockwiseArc(
        to path: inout Path,
        center: CGPoint,
        radius: CGFloat,
        from start: CGPoint,
        to end: CGPoint
    ) {
        let r = Double(radius)
        guard r > 1e-4, hypot(Double(end.x - start.x), Double(end.y - start.y)) > 1e-4 else {
            path.addLine(to: end)
            return
        }
        let r0x = Double(start.x - center.x)
        let r0y = Double(start.y - center.y)
        let r1x = Double(end.x - center.x)
        let r1y = Double(end.y - center.y)
        let len0 = hypot(r0x, r0y)
        let len1 = hypot(r1x, r1y)
        guard len0 > 1e-6, len1 > 1e-6 else {
            path.addLine(to: end)
            return
        }
        let u0x = r0x / len0, u0y = r0y / len0
        let u1x = r1x / len1, u1y = r1y / len1
        let delta = acos(BondMath.clamp(u0x * u1x + u0y * u1y, -1, 1))
        guard delta > 1e-6 else {
            path.addLine(to: end)
            return
        }
        // Emit the exact cubic Bézier for a clockwise arc (delta <= pi/2) directly from
        // `start` to `end` so CGPath never inserts a float32 connector micro-line before the arc.
        let k = (4.0 / 3.0) * tan(delta / 4.0) * r
        let t0x = -u0y, t0y = u0x
        let t1x = -u1y, t1y = u1x
        let c1 = CGPoint(x: Double(start.x) + k * t0x, y: Double(start.y) + k * t0y)
        let c2 = CGPoint(x: Double(end.x) - k * t1x, y: Double(end.y) - k * t1y)
        path.addCurve(to: end, control1: c1, control2: c2)
    }

    static func addCanonicalRoundedRect(
        to path: inout Path,
        rect: CanonicalRect,
        rLeft: Double,
        rRight: Double,
        xform: Transform
    ) {
        func pt(_ u: Double, _ v: Double) -> CGPoint { xform.fromCanonical(u, v) }
        let startPt = pt(rect.u0 + rLeft, rect.v0)
        path.move(to: startPt)
        let topRightStart = pt(rect.u1 - rRight, rect.v0)
        path.addLine(to: topRightStart)
        if rRight > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(rect.u1 - rRight, rect.v0 + rRight), radius: CGFloat(rRight),
                from: topRightStart, to: pt(rect.u1, rect.v0 + rRight)
            )
        }
        let bottomRightStart = pt(rect.u1, rect.v1 - rRight)
        path.addLine(to: bottomRightStart)
        if rRight > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(rect.u1 - rRight, rect.v1 - rRight), radius: CGFloat(rRight),
                from: bottomRightStart, to: pt(rect.u1 - rRight, rect.v1)
            )
        }
        let bottomLeftStart = pt(rect.u0 + rLeft, rect.v1)
        path.addLine(to: bottomLeftStart)
        if rLeft > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(rect.u0 + rLeft, rect.v1 - rLeft), radius: CGFloat(rLeft),
                from: bottomLeftStart, to: pt(rect.u0, rect.v1 - rLeft)
            )
        }
        let topLeftStart = pt(rect.u0, rect.v0 + rLeft)
        path.addLine(to: topLeftStart)
        if rLeft > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(rect.u0 + rLeft, rect.v0 + rLeft), radius: CGFloat(rLeft),
                from: topLeftStart, to: startPt
            )
        }
        path.closeSubpath()
    }

    static func makeEnvelopePieces(
        rect: CanonicalRect,
        rLeft: Double,
        rRight: Double,
        isTop: Bool,
        idOffset: Int
    ) -> [EnvelopePiece] {
        let sign = isTop ? -1.0 : 1.0
        var pieces: [EnvelopePiece] = []
        if rLeft > 1e-4 {
            pieces.append(.arc(
                id: idOffset,
                uStart: rect.u0,
                uEnd: rect.u0 + rLeft,
                cx: rect.u0 + rLeft,
                cy: isTop ? rect.v0 + rLeft : rect.v1 - rLeft,
                r: rLeft,
                sign: sign
            ))
        }
        if rect.u1 - rRight > rect.u0 + rLeft + 1e-6 {
            pieces.append(.line(
                id: idOffset + 1,
                uStart: rect.u0 + rLeft,
                uEnd: rect.u1 - rRight,
                v: isTop ? rect.v0 : rect.v1
            ))
        }
        if rRight > 1e-4 {
            pieces.append(.arc(
                id: idOffset + 2,
                uStart: rect.u1 - rRight,
                uEnd: rect.u1,
                cx: rect.u1 - rRight,
                cy: isTop ? rect.v0 + rRight : rect.v1 - rRight,
                r: rRight,
                sign: sign
            ))
        }
        return pieces
    }

    static func findEnvelopePiece(in pieces: [EnvelopePiece], at u: Double) -> EnvelopePiece? {
        pieces.first { u >= $0.uStart - 1e-7 && u <= $0.uEnd + 1e-7 }
    }

    static func evalEnvelope(in pieces: [EnvelopePiece], at u: Double) -> Double? {
        findEnvelopePiece(in: pieces, at: u)?.eval(at: u)
    }

    static func intersectEnvelopePieces(_ a: EnvelopePiece, _ b: EnvelopePiece) -> [Double] {
        let lo = max(a.uStart, b.uStart)
        let hi = min(a.uEnd, b.uEnd)
        guard hi > lo + 1e-7 else { return [] }

        switch (a, b) {
        case (.line, .line):
            return []
        case (.line(_, _, _, let v), .arc(_, _, _, let cx, let cy, let r, let sign)),
             (.arc(_, _, _, let cx, let cy, let r, let sign), .line(_, _, _, let v)):
            let dy = v - cy
            let disc = r * r - dy * dy
            guard sign * dy >= -1e-7, disc >= 0 else { return [] }
            let du = sqrt(max(0, disc))
            return [cx - du, cx + du].filter { $0 > lo + 1e-7 && $0 < hi - 1e-7 }
        case (.arc(_, _, _, let cx1, let cy1, let r1, let s1),
              .arc(_, _, _, let cx2, let cy2, let r2, let s2)):
            let dx = cx2 - cx1
            let dy = cy2 - cy1
            let d2 = dx * dx + dy * dy
            let d = sqrt(d2)
            guard d > 1e-7, d <= r1 + r2 + 1e-7, d >= abs(r1 - r2) - 1e-7 else { return [] }
            let aDist = (r1 * r1 - r2 * r2 + d2) / (2 * d)
            let h2 = r1 * r1 - aDist * aDist
            guard h2 >= -1e-7 else { return [] }
            let h = sqrt(max(0, h2))
            let mx = cx1 + (aDist * dx) / d
            let my = cy1 + (aDist * dy) / d
            var hits: [Double] = []
            for sign in [1.0, -1.0] {
                let px = mx + (sign * h * -dy) / d
                let py = my + (sign * h * dx) / d
                if px > lo + 1e-7, px < hi - 1e-7,
                   s1 * (py - cy1) >= -1e-5, s2 * (py - cy2) >= -1e-5 {
                    hits.append(px)
                }
            }
            return hits
        }
    }

    static func buildEnvelopeRuns(
        piecesA: [EnvelopePiece],
        piecesB: [EnvelopePiece],
        bridge: EnvelopePiece?,
        isTop: Bool
    ) -> [EnvelopeRun] {
        var rawUs: [Double] = []
        for p in piecesA { rawUs.append(p.uStart); rawUs.append(p.uEnd) }
        for p in piecesB { rawUs.append(p.uStart); rawUs.append(p.uEnd) }
        if let bridge { rawUs.append(bridge.uStart); rawUs.append(bridge.uEnd) }
        for pa in piecesA {
            for pb in piecesB {
                rawUs.append(contentsOf: intersectEnvelopePieces(pa, pb))
            }
        }
        rawUs.sort()
        var us: [Double] = []
        for u in rawUs {
            if let last = us.last, u - last <= 1e-6 { continue }
            us.append(u)
        }

        var runs: [EnvelopeRun] = []
        guard us.count >= 2 else { return runs }
        for i in 0..<(us.count - 1) {
            let u0 = us[i]
            let u1 = us[i + 1]
            guard u1 - u0 > 1e-6 else { continue }
            let uMid = (u0 + u1) / 2
            var candidates: [EnvelopePiece] = []
            if let pa = findEnvelopePiece(in: piecesA, at: uMid) { candidates.append(pa) }
            if let pb = findEnvelopePiece(in: piecesB, at: uMid) { candidates.append(pb) }
            if let bridge, uMid >= bridge.uStart - 1e-7, uMid <= bridge.uEnd + 1e-7 {
                candidates.append(bridge)
            }
            guard var winner = candidates.first else { continue }
            var bestV = winner.eval(at: uMid)
            for candidate in candidates.dropFirst() {
                let v = candidate.eval(at: uMid)
                if isTop ? (v < bestV - 1e-7) : (v > bestV + 1e-7) {
                    winner = candidate
                    bestV = v
                }
            }

            if var prev = runs.last, abs(prev.u1 - u0) <= 1e-5 {
                let sameLine: Bool
                if case .line(_, _, _, let v1) = prev.piece, case .line(_, _, _, let v2) = winner {
                    sameLine = abs(v1 - v2) <= 1e-6
                } else {
                    sameLine = false
                }
                if prev.piece.id == winner.id || sameLine {
                    prev.u1 = u1
                    runs[runs.count - 1] = prev
                    continue
                }
            }
            runs.append(EnvelopeRun(u0: u0, u1: u1, piece: winner))
        }
        return runs
    }

    /// Exact union outline of two canonical rounded rectangles when the neck solver degenerates.
    /// Never fills empty area outside `shape(A) ∪ shape(B)`: emits one closed merged subpath when
    /// the shapes touch or overlap across a valid vertical span, or two separate rounded-rect
    /// subpaths when geometrically disjoint.
    static func canonicalUnionPath(
        A: CanonicalRect,
        rAFar: Double,
        rAFace: Double,
        B: CanonicalRect,
        rBFace: Double,
        rBFar: Double,
        xform: Transform
    ) -> Path {
        func twoSeparate() -> Path {
            var path = Path()
            addCanonicalRoundedRect(to: &path, rect: A, rLeft: rAFar, rRight: rAFace, xform: xform)
            addCanonicalRoundedRect(to: &path, rect: B, rLeft: rBFace, rRight: rBFar, xform: xform)
            return path
        }

        let topA = makeEnvelopePieces(rect: A, rLeft: rAFar, rRight: rAFace, isTop: true, idOffset: 0)
        let botA = makeEnvelopePieces(rect: A, rLeft: rAFar, rRight: rAFace, isTop: false, idOffset: 10)
        let topB = makeEnvelopePieces(rect: B, rLeft: rBFace, rRight: rBFar, isTop: true, idOffset: 20)
        let botB = makeEnvelopePieces(rect: B, rLeft: rBFace, rRight: rBFar, isTop: false, idOffset: 30)

        var topBridge: EnvelopePiece?
        var botBridge: EnvelopePiece?

        let uOverlap0 = max(A.u0, B.u0)
        let uOverlap1 = min(A.u1, B.u1)

        if uOverlap0 > uOverlap1 {
            guard uOverlap0 - uOverlap1 <= 1e-3 else { return twoSeparate() }
            let aFirst = A.u1 <= B.u0
            let uLeft = aFirst ? A.u1 : B.u1
            let uRight = aFirst ? B.u0 : A.u0
            guard
                let tL = evalEnvelope(in: aFirst ? topA : topB, at: uLeft),
                let bL = evalEnvelope(in: aFirst ? botA : botB, at: uLeft),
                let tR = evalEnvelope(in: aFirst ? topB : topA, at: uRight),
                let bR = evalEnvelope(in: aFirst ? botB : botA, at: uRight)
            else { return twoSeparate() }
            let vTop = max(tL, tR)
            let vBot = min(bL, bR)
            guard vBot - vTop > 1e-3 else { return twoSeparate() }
            topBridge = .line(id: 40, uStart: uLeft, uEnd: uRight, v: vTop)
            botBridge = .line(id: 41, uStart: uLeft, uEnd: uRight, v: vBot)
        } else {
            func verticalOverlapSpan(at u: Double) -> Double {
                guard
                    let tA = evalEnvelope(in: topA, at: u),
                    let bA = evalEnvelope(in: botA, at: u),
                    let tB = evalEnvelope(in: topB, at: u),
                    let bB = evalEnvelope(in: botB, at: u)
                else { return -1 }
                return min(bA, bB) - max(tA, tB)
            }
            let spanStart = verticalOverlapSpan(at: uOverlap0)
            let spanEnd = verticalOverlapSpan(at: uOverlap1)
            let spanMid = verticalOverlapSpan(at: (uOverlap0 + uOverlap1) / 2)
            guard spanStart >= -1e-3, spanEnd >= -1e-3, spanMid > 1e-3 else {
                return twoSeparate()
            }
        }

        let topRuns = buildEnvelopeRuns(piecesA: topA, piecesB: topB, bridge: topBridge, isTop: true)
        let botRuns = buildEnvelopeRuns(piecesA: botA, piecesB: botB, bridge: botBridge, isTop: false)
        guard let firstTop = topRuns.first, !botRuns.isEmpty else { return twoSeparate() }

        func pt(_ u: Double, _ v: Double) -> CGPoint { xform.fromCanonical(u, v) }

        let startU = firstTop.u0
        let startV = firstTop.piece.eval(at: startU)
        var curU = startU
        var curV = startV
        var path = Path()
        path.move(to: pt(curU, curV))

        func emitLine(to u: Double, _ v: Double) {
            if hypot(u - curU, v - curV) > 1e-4 {
                path.addLine(to: pt(u, v))
                curU = u
                curV = v
            }
        }

        for run in topRuns {
            let p0v = run.piece.eval(at: run.u0)
            let p1v = run.piece.eval(at: run.u1)
            emitLine(to: run.u0, p0v)
            switch run.piece {
            case .line:
                emitLine(to: run.u1, p1v)
            case .arc(_, _, _, let cx, let cy, let r, _):
                if hypot(run.u1 - curU, p1v - curV) > 1e-4 {
                    addSmallClockwiseArc(
                        to: &path,
                        center: pt(cx, cy),
                        radius: CGFloat(r),
                        from: pt(curU, curV),
                        to: pt(run.u1, p1v)
                    )
                    curU = run.u1
                    curV = p1v
                }
            }
        }

        for run in botRuns.reversed() {
            let p0v = run.piece.eval(at: run.u1)
            let p1v = run.piece.eval(at: run.u0)
            emitLine(to: run.u1, p0v)
            switch run.piece {
            case .line:
                emitLine(to: run.u0, p1v)
            case .arc(_, _, _, let cx, let cy, let r, _):
                if hypot(run.u0 - curU, p1v - curV) > 1e-4 {
                    addSmallClockwiseArc(
                        to: &path,
                        center: pt(cx, cy),
                        radius: CGFloat(r),
                        from: pt(curU, curV),
                        to: pt(run.u0, p1v)
                    )
                    curU = run.u0
                    curV = p1v
                }
            }
        }

        emitLine(to: startU, startV)
        path.closeSubpath()
        return path
    }

    static func unbondedPath(
        source: CGRect,
        target: CGRect,
        axis: BondAxis,
        sourceRadius: Double,
        targetRadius: Double,
        dockRadii: DockRadii?
    ) -> Path {
        let dir: Int = axis == .x
            ? (target.midX >= source.midX ? 1 : -1)
            : (target.midY >= source.midY ? 1 : -1)
        let xform = Transform(axis: axis, dir: dir)
        let A = xform.rectToCanonical(source)
        let B = xform.rectToCanonical(target)
        let rAFar = BondMath.clamp(sourceRadius.isFinite ? sourceRadius : 0, 0, min(A.w, A.h) / 2)
        let rBFar = BondMath.clamp(targetRadius.isFinite ? targetRadius : 0, 0, min(B.w, B.h) / 2)
        let rOut = max(0, (dockRadii?.rOut).flatMap { $0.isFinite ? $0 : nil } ?? 0)
        let rAFace = dockRadii != nil ? (rAFar > 1e-4 ? BondMath.clamp(rOut, 0, min(A.w, A.h) / 2) : 0) : rAFar
        let rBFace = dockRadii != nil ? (rBFar > 1e-4 ? BondMath.clamp(rOut, 0, min(B.w, B.h) / 2) : 0) : rBFar

        var path = Path()
        addCanonicalRoundedRect(to: &path, rect: A, rLeft: rAFar, rRight: rAFace, xform: xform)
        addCanonicalRoundedRect(to: &path, rect: B, rLeft: rBFace, rRight: rBFar, xform: xform)
        return path
    }

    static func build(
        source: CGRect,
        target: CGRect,
        axis: BondAxis,
        progress: Double,
        sourceRadius: Double,
        targetRadius: Double,
        dockRadii: DockRadii?,
        overlap: Double
    ) -> (path: Path, neck: BondNeckGeometry?) {
        let dir: Int = axis == .x
            ? (target.midX >= source.midX ? 1 : -1)
            : (target.midY >= source.midY ? 1 : -1)
        let xform = Transform(axis: axis, dir: dir)
        let A = xform.rectToCanonical(source)
        let B = xform.rectToCanonical(target)
        let rAFar = BondMath.clamp(sourceRadius.isFinite ? sourceRadius : 0, 0, min(A.w, A.h) / 2)
        let rBFar = BondMath.clamp(targetRadius.isFinite ? targetRadius : 0, 0, min(B.w, B.h) / 2)

        let rIn = max(0, (dockRadii?.rIn).flatMap { $0.isFinite ? $0 : nil } ?? 0)
        let rOut = max(0, (dockRadii?.rOut).flatMap { $0.isFinite ? $0 : nil } ?? 0)
        // Because rIn * rOut == 0, `rIn + rOut` transitions continuously through 0 at t = s,
        // keeping facing corners G1 tangent-continuous on both sides of the split.
        let activeFacingRadius = rIn + rOut
        let rAFace = dockRadii != nil ? (rAFar > 1e-4 ? BondMath.clamp(activeFacingRadius, 0, min(A.w, A.h) / 2) : 0) : rAFar
        let rBFace = dockRadii != nil ? (rBFar > 1e-4 ? BondMath.clamp(activeFacingRadius, 0, min(B.w, B.h) / 2) : 0) : rBFar

        let vMin = max(A.v0, B.v0)
        let vMax = min(A.v1, B.v1)
        let hasOverlapBand = vMax - vMin > 1e-3
        let cv = hasOverlapBand ? (vMin + vMax) / 2 : ((A.v0 + A.v1) / 2 + (B.v0 + B.v1) / 2) / 2
        let H = hasOverlapBand ? vMax - vMin : min(A.h, B.h)

        let p = BondMath.clamp(progress.isFinite ? progress : 0, 0, 1)
        let wMin = min(0.08 * H, max(1.0, 0.04 * H))
        let wMax = 0.44 * H
        let rInBonus = 0.04 * H * BondMath.clamp(rIn / max(1e-3, H / 2), 0, 1)
        let wHalf = wMin + (wMax - wMin) * pow(1 - p, 1.35) + rInBonus * (1 - p)

        guard
            let top = solveHalfNeckTop(
                source: A, rAFace: rAFace, target: B, rBFace: rBFace,
                vMin: vMin, cv: cv, wHalf: wHalf, p: p, rIn: rIn, overlap: overlap
            ),
            let bottom = solveHalfNeckBottom(
                source: A, rAFace: rAFace, target: B, rBFace: rBFace,
                vMax: vMax, cv: cv, wHalf: wHalf, p: p, rIn: rIn, overlap: overlap
            )
        else {
            // When the neck degenerates (zero gap with zero facing radii, or overlapping/nested rects),
            // emit the exact union silhouette of source and target instead of their bounding box.
            let unionPath = canonicalUnionPath(
                A: A, rAFar: rAFar, rAFace: rAFace,
                B: B, rBFace: rBFace, rBFar: rBFar,
                xform: xform
            )
            return (unionPath, nil)
        }

        func pt(_ u: Double, _ v: Double) -> CGPoint { xform.fromCanonical(u, v) }

        var path = Path()
        let startPt = pt(A.u0 + rAFar, A.v0)
        path.move(to: startPt)

        // 1-2. Source top edge and top-right facing corner/wall to top neck start.
        let aTopRightStart = pt(A.u1 - rAFace, A.v0)
        path.addLine(to: aTopRightStart)
        let topStartPt = pt(top.start.u, top.start.v)
        if top.start.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u1 - rAFace, A.v0 + rAFace), radius: CGFloat(rAFace),
                from: aTopRightStart, to: topStartPt
            )
        } else {
            if rAFace > 1e-4 {
                let aRightTop = pt(A.u1, A.v0 + rAFace)
                addSmallClockwiseArc(
                    to: &path, center: pt(A.u1 - rAFace, A.v0 + rAFace), radius: CGFloat(rAFace),
                    from: aTopRightStart, to: aRightTop
                )
            }
            if abs(top.start.v - (A.v0 + rAFace)) > 1e-4 {
                path.addLine(to: topStartPt)
            }
        }

        // 3. Top neck cubic Bézier (source -> target).
        let topEndPt = pt(top.end.u, top.end.v)
        path.addCurve(
            to: topEndPt,
            control1: pt(top.c1.u, top.c1.v),
            control2: pt(top.c2.u, top.c2.v)
        )

        // 4. Target top-left facing wall/corner to target top edge.
        let bTopLeftEnd = pt(B.u0 + rBFace, B.v0)
        if top.end.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u0 + rBFace, B.v0 + rBFace), radius: CGFloat(rBFace),
                from: topEndPt, to: bTopLeftEnd
            )
        } else {
            let bLeftTop = pt(B.u0, B.v0 + rBFace)
            if abs(top.end.v - (B.v0 + rBFace)) > 1e-4 {
                path.addLine(to: bLeftTop)
            }
            if rBFace > 1e-4 {
                addSmallClockwiseArc(
                    to: &path, center: pt(B.u0 + rBFace, B.v0 + rBFace), radius: CGFloat(rBFace),
                    from: bLeftTop, to: bTopLeftEnd
                )
            }
        }

        // 5. Target far perimeter (top -> right -> bottom).
        let bTopRightStart = pt(B.u1 - rBFar, B.v0)
        path.addLine(to: bTopRightStart)
        if rBFar > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u1 - rBFar, B.v0 + rBFar), radius: CGFloat(rBFar),
                from: bTopRightStart, to: pt(B.u1, B.v0 + rBFar)
            )
        }
        let bBottomRightStart = pt(B.u1, B.v1 - rBFar)
        path.addLine(to: bBottomRightStart)
        if rBFar > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u1 - rBFar, B.v1 - rBFar), radius: CGFloat(rBFar),
                from: bBottomRightStart, to: pt(B.u1 - rBFar, B.v1)
            )
        }

        // 6. Target bottom-left facing corner/wall to bottom neck start.
        let bBottomLeftStart = pt(B.u0 + rBFace, B.v1)
        path.addLine(to: bBottomLeftStart)
        let bottomStartPt = pt(bottom.start.u, bottom.start.v)
        if bottom.start.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u0 + rBFace, B.v1 - rBFace), radius: CGFloat(rBFace),
                from: bBottomLeftStart, to: bottomStartPt
            )
        } else {
            if rBFace > 1e-4 {
                let bLeftBottom = pt(B.u0, B.v1 - rBFace)
                addSmallClockwiseArc(
                    to: &path, center: pt(B.u0 + rBFace, B.v1 - rBFace), radius: CGFloat(rBFace),
                    from: bBottomLeftStart, to: bLeftBottom
                )
            }
            if abs(bottom.start.v - (B.v1 - rBFace)) > 1e-4 {
                path.addLine(to: bottomStartPt)
            }
        }

        // 7. Bottom neck cubic Bézier (target -> source).
        let bottomEndPt = pt(bottom.end.u, bottom.end.v)
        path.addCurve(
            to: bottomEndPt,
            control1: pt(bottom.c1.u, bottom.c1.v),
            control2: pt(bottom.c2.u, bottom.c2.v)
        )

        // 8. Source bottom-right facing wall/corner back to source bottom edge.
        let aBottomRightEnd = pt(A.u1 - rAFace, A.v1)
        if bottom.end.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u1 - rAFace, A.v1 - rAFace), radius: CGFloat(rAFace),
                from: bottomEndPt, to: aBottomRightEnd
            )
        } else {
            let aRightBottom = pt(A.u1, A.v1 - rAFace)
            if abs(bottom.end.v - (A.v1 - rAFace)) > 1e-4 {
                path.addLine(to: aRightBottom)
            }
            if rAFace > 1e-4 {
                addSmallClockwiseArc(
                    to: &path, center: pt(A.u1 - rAFace, A.v1 - rAFace), radius: CGFloat(rAFace),
                    from: aRightBottom, to: aBottomRightEnd
                )
            }
        }

        // 9. Source far perimeter (bottom -> left -> top-left) and close.
        let aBottomLeftStart = pt(A.u0 + rAFar, A.v1)
        path.addLine(to: aBottomLeftStart)
        if rAFar > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u0 + rAFar, A.v1 - rAFar), radius: CGFloat(rAFar),
                from: aBottomLeftStart, to: pt(A.u0, A.v1 - rAFar)
            )
        }
        let aTopLeftStart = pt(A.u0, A.v0 + rAFar)
        path.addLine(to: aTopLeftStart)
        if rAFar > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u0 + rAFar, A.v0 + rAFar), radius: CGFloat(rAFar),
                from: aTopLeftStart, to: startPt
            )
        }
        path.closeSubpath()
        let neck = BondNeckGeometry(
            top: BondCubicSegment(
                p0: topStartPt,
                c1: pt(top.c1.u, top.c1.v),
                c2: pt(top.c2.u, top.c2.v),
                p3: topEndPt
            ),
            bottom: BondCubicSegment(
                p0: bottomStartPt,
                c1: pt(bottom.c1.u, bottom.c1.v),
                c2: pt(bottom.c2.u, bottom.c2.v),
                p3: bottomEndPt
            ),
            axis: axis
        )
        return (path, neck)
    }
}
