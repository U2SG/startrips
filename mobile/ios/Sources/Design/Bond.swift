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
    let config: BondStateConfig
    private(set) var state: BondState = .approach
    private(set) var progress: Double = 0

    init(config: BondStateConfig) throws {
        guard config.gBond.isFinite else {
            throw BondError.invalidStateConfig("gBond must be finite (got \(config.gBond))")
        }
        guard config.gBreak.isFinite, config.gBreak > 0, config.gBreak > config.gBond else {
            throw BondError.invalidStateConfig("gBreak must be finite, > 0, and > gBond (got \(config.gBreak))")
        }
        self.config = config
    }

    var snapshot: BondSnapshot {
        BondSnapshot(state: state, progress: progress)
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

        guard insetSource.width > 0, insetSource.height > 0,
              insetTarget.width > 0, insetTarget.height > 0 else {
            return Path()
        }

        if !bonded {
            var path = Path()
            addRoundedRect(to: &path, rect: insetSource, radius: rA)
            addRoundedRect(to: &path, rect: insetTarget, radius: rB)
            return path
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
            dockRadii: dockRadii,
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
            dockRadii: dockRadii,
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

    private func insetRect(_ rect: CGRect, by amount: CGFloat) -> CGRect {
        let maxDx = rect.width / 2
        let maxDy = rect.height / 2
        let dx = min(maxDx, amount)
        let dy = min(maxDy, amount)
        return rect.insetBy(dx: dx, dy: dy)
    }

    private func addRoundedRect(to path: inout Path, rect: CGRect, radius: CGFloat) {
        let r = min(max(0, radius), min(rect.width, rect.height) / 2)
        if r <= 1e-4 {
            path.addRect(rect)
        } else {
            path.addRoundedRect(in: rect, cornerSize: CGSize(width: r, height: r), style: .circular)
        }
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

    static func topAttachSource(_ rect: CanonicalRect, r: Double, v: Double) -> Attach {
        if r > 1e-4 && v < rect.v0 + r {
            let cosT = BondMath.clamp(1 - (v - rect.v0) / r, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u1 - r + r * sinT, v: v, tu: cosT, tv: sinT, onArc: true)
        }
        return Attach(u: rect.u1, v: v, tu: 0, tv: 1, onArc: false)
    }

    static func topAttachTarget(_ rect: CanonicalRect, r: Double, v: Double) -> Attach {
        if r > 1e-4 && v < rect.v0 + r {
            let cosT = BondMath.clamp(1 - (v - rect.v0) / r, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u0 + r - r * sinT, v: v, tu: cosT, tv: -sinT, onArc: true)
        }
        return Attach(u: rect.u0, v: v, tu: 0, tv: -1, onArc: false)
    }

    static func bottomAttachTarget(_ rect: CanonicalRect, r: Double, v: Double) -> Attach {
        if r > 1e-4 && v > rect.v1 - r {
            let cosT = BondMath.clamp(1 - (rect.v1 - v) / r, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u0 + r - r * sinT, v: v, tu: -cosT, tv: -sinT, onArc: true)
        }
        return Attach(u: rect.u0, v: v, tu: 0, tv: -1, onArc: false)
    }

    static func bottomAttachSource(_ rect: CanonicalRect, r: Double, v: Double) -> Attach {
        if r > 1e-4 && v > rect.v1 - r {
            let cosT = BondMath.clamp(1 - (rect.v1 - v) / r, 1e-4, 1 - 1e-6)
            let sinT = sqrt(max(1e-9, 1 - cosT * cosT))
            return Attach(u: rect.u1 - r + r * sinT, v: v, tu: -cosT, tv: sinT, onArc: true)
        }
        return Attach(u: rect.u1, v: v, tu: 0, tv: 1, onArc: false)
    }

    static func solveHalfNeckTop(
        source: CanonicalRect, rA: Double,
        target: CanonicalRect, rB: Double,
        vMin: Double, cv: Double, wHalf: Double,
        p: Double, rIn: Double, overlap: Double
    ) -> HalfNeck? {
        let vWaist = cv - wHalf
        let maxReach = 3.5 * wHalf
        let minBelowWaist = 0.12 * wHalf

        func initialV(_ rect: CanonicalRect, _ r: Double) -> Double {
            let loEdge = rect.v0 + max(1e-3, r * 0.015)
            let hiBound = max(loEdge, vWaist - minBelowWaist)
            let hullFloor = max(loEdge, cv - maxReach)
            let lo = min(hullFloor, hiBound)
            if rect.v0 + r < vMin - 0.5 {
                let availableFlare = max(0, vMin - (rect.v0 + r))
                let wallFlare = min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p))
                let flared = vMin - wallFlare
                let stretched = vMin + 0.65 * max(0, vWaist - vMin)
                return BondMath.clamp(flared + (stretched - flared) * p, lo, hiBound)
            }
            let lambda = 0.24 + 0.52 * p
            return BondMath.clamp(rect.v0 + lambda * max(0, vWaist - rect.v0), lo, hiBound)
        }

        var vA = initialV(source, rA)
        var vB = initialV(target, rB)
        var a = topAttachSource(source, r: rA, v: vA)
        var b = topAttachTarget(target, r: rB, v: vB)

        if a.u >= b.u - 1e-3 {
            vA = min(vA, source.v0 + max(1e-3, rA * 0.02))
            vB = min(vB, target.v0 + max(1e-3, rB * 0.02))
            a = topAttachSource(source, r: rA, v: vA)
            b = topAttachTarget(target, r: rB, v: vB)
        }

        guard b.u - a.u > 1e-3 else { return nil }

        func refine(initial: Double, rect: CanonicalRect, r: Double, isSource: Bool, otherU: Double) -> (Double, Attach) {
            let eval: (Double) -> Attach = { isSource ? topAttachSource(rect, r: r, v: $0) : topAttachTarget(rect, r: r, v: $0) }
            let base = eval(initial)
            let k = (4.0 / 3.0) * max(0, vWaist - initial) / max(1e-4, abs(base.tv))
            let span = max(1e-3, isSource ? otherU - base.u : base.u - otherU)
            if !base.onArc || k * base.tu <= 0.48 * span { return (initial, base) }
            var lo = initial
            var hi = max(initial, vWaist - 0.02 * wHalf)
            for _ in 0..<10 {
                let mid = (lo + hi) / 2
                let cand = eval(mid)
                let candK = (4.0 / 3.0) * max(0, vWaist - mid) / max(1e-4, abs(cand.tv))
                let candSpan = max(1e-3, isSource ? otherU - cand.u : cand.u - otherU)
                if candK * cand.tu > 0.48 * candSpan { lo = mid } else { hi = mid }
            }
            return (hi, eval(hi))
        }

        (vA, a) = refine(initial: vA, rect: source, r: rA, isSource: true, otherU: b.u)
        (vB, b) = refine(initial: vB, rect: target, r: rB, isSource: false, otherU: a.u)
        guard b.u - a.u > 1e-3 else { return nil }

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
        source: CanonicalRect, rA: Double,
        target: CanonicalRect, rB: Double,
        vMax: Double, cv: Double, wHalf: Double,
        p: Double, rIn: Double, overlap: Double
    ) -> HalfNeck? {
        let vWaist = cv + wHalf
        let maxReach = 3.5 * wHalf
        let minAboveWaist = 0.12 * wHalf

        func initialV(_ rect: CanonicalRect, _ r: Double) -> Double {
            let hiEdge = rect.v1 - max(1e-3, r * 0.015)
            let loBound = min(hiEdge, vWaist + minAboveWaist)
            let hullCeil = min(hiEdge, cv + maxReach)
            let hi = max(hullCeil, loBound)
            if rect.v1 - r > vMax + 0.5 {
                let availableFlare = max(0, (rect.v1 - r) - vMax)
                let wallFlare = min(availableFlare, rIn * (1 - 0.5 * p) + overlap * (1 - p))
                let flared = vMax + wallFlare
                let stretched = vMax - 0.65 * max(0, vMax - vWaist)
                return BondMath.clamp(flared + (stretched - flared) * p, loBound, hi)
            }
            let lambda = 0.24 + 0.52 * p
            return BondMath.clamp(rect.v1 - lambda * max(0, rect.v1 - vWaist), loBound, hi)
        }

        var vB = initialV(target, rB)
        var vA = initialV(source, rA)
        var b = bottomAttachTarget(target, r: rB, v: vB)
        var a = bottomAttachSource(source, r: rA, v: vA)

        if a.u >= b.u - 1e-3 {
            vA = max(vA, source.v1 - max(1e-3, rA * 0.02))
            vB = max(vB, target.v1 - max(1e-3, rB * 0.02))
            b = bottomAttachTarget(target, r: rB, v: vB)
            a = bottomAttachSource(source, r: rA, v: vA)
        }

        guard b.u - a.u > 1e-3 else { return nil }

        func refine(initial: Double, rect: CanonicalRect, r: Double, isSource: Bool, otherU: Double) -> (Double, Attach) {
            let eval: (Double) -> Attach = { isSource ? bottomAttachSource(rect, r: r, v: $0) : bottomAttachTarget(rect, r: r, v: $0) }
            let base = eval(initial)
            let k = (4.0 / 3.0) * max(0, initial - vWaist) / max(1e-4, abs(base.tv))
            let span = max(1e-3, isSource ? otherU - base.u : base.u - otherU)
            if !base.onArc || k * abs(base.tu) <= 0.48 * span { return (initial, base) }
            var hi = initial
            var lo = min(initial, vWaist + 0.02 * wHalf)
            for _ in 0..<10 {
                let mid = (lo + hi) / 2
                let cand = eval(mid)
                let candK = (4.0 / 3.0) * max(0, mid - vWaist) / max(1e-4, abs(cand.tv))
                let candSpan = max(1e-3, isSource ? otherU - cand.u : cand.u - otherU)
                if candK * abs(cand.tu) > 0.48 * candSpan { hi = mid } else { lo = mid }
            }
            return (lo, eval(lo))
        }

        (vB, b) = refine(initial: vB, rect: target, r: rB, isSource: false, otherU: a.u)
        (vA, a) = refine(initial: vA, rect: source, r: rA, isSource: true, otherU: b.u)
        guard b.u - a.u > 1e-3 else { return nil }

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
        guard radius > 1e-4, hypot(end.x - start.x, end.y - start.y) > 1e-4 else {
            path.addLine(to: end)
            return
        }
        let startAngle = Angle(radians: Double(atan2(start.y - center.y, start.x - center.x)))
        let endAngle = Angle(radians: Double(atan2(end.y - center.y, end.x - center.x)))
        // In SwiftUI's flipped y-down coordinate system, `clockwise: false` sweeps
        // in the increasing-angle direction (visually clockwise).
        path.addArc(center: center, radius: radius, startAngle: startAngle, endAngle: endAngle, clockwise: false)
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
        let rA = BondMath.clamp(sourceRadius.isFinite ? sourceRadius : 0, 0, min(A.w, A.h) / 2)
        let rB = BondMath.clamp(targetRadius.isFinite ? targetRadius : 0, 0, min(B.w, B.h) / 2)

        let vMin = max(A.v0, B.v0)
        let vMax = min(A.v1, B.v1)
        let hasOverlapBand = vMax - vMin > 1e-3
        let cv = hasOverlapBand ? (vMin + vMax) / 2 : ((A.v0 + A.v1) / 2 + (B.v0 + B.v1) / 2) / 2
        let H = hasOverlapBand ? vMax - vMin : min(A.h, B.h)

        let p = BondMath.clamp(progress.isFinite ? progress : 0, 0, 1)
        let rIn = max(0, (dockRadii?.rIn).flatMap { $0.isFinite ? $0 : nil } ?? 0)
        let wMin = min(0.08 * H, max(1.0, 0.04 * H))
        let wMax = 0.44 * H
        let rInBonus = 0.04 * H * BondMath.clamp(rIn / max(1e-3, H / 2), 0, 1)
        let wHalf = wMin + (wMax - wMin) * pow(1 - p, 1.35) + rInBonus * (1 - p)

        guard
            let top = solveHalfNeckTop(
                source: A, rA: rA, target: B, rB: rB,
                vMin: vMin, cv: cv, wHalf: wHalf, p: p, rIn: rIn, overlap: overlap
            ),
            let bottom = solveHalfNeckBottom(
                source: A, rA: rA, target: B, rB: rB,
                vMax: vMax, cv: cv, wHalf: wHalf, p: p, rIn: rIn, overlap: overlap
            )
        else {
            let union = source.union(target)
            let r = CGFloat(min(max(rA, rB), Double(min(union.width, union.height)) / 2))
            return (Path(roundedRect: union, cornerRadius: r, style: .circular), nil)
        }

        func pt(_ u: Double, _ v: Double) -> CGPoint { xform.fromCanonical(u, v) }

        var path = Path()
        let startPt = pt(A.u0 + rA, A.v0)
        path.move(to: startPt)

        // 1. Source top edge.
        let aTopRightStart = pt(A.u1 - rA, A.v0)
        path.addLine(to: aTopRightStart)

        // 2. Source top-right corner/wall to top neck start.
        let topStartPt = pt(top.start.u, top.start.v)
        if top.start.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u1 - rA, A.v0 + rA), radius: CGFloat(rA),
                from: aTopRightStart, to: topStartPt
            )
        } else {
            if rA > 1e-4 {
                let aRightTop = pt(A.u1, A.v0 + rA)
                addSmallClockwiseArc(
                    to: &path, center: pt(A.u1 - rA, A.v0 + rA), radius: CGFloat(rA),
                    from: aTopRightStart, to: aRightTop
                )
            }
            path.addLine(to: topStartPt)
        }

        // 3. Top neck cubic Bézier (source -> target).
        let topEndPt = pt(top.end.u, top.end.v)
        path.addCurve(
            to: topEndPt,
            control1: pt(top.c1.u, top.c1.v),
            control2: pt(top.c2.u, top.c2.v)
        )

        // 4. Target top-left wall/corner to target top edge.
        let bTopLeftEnd = pt(B.u0 + rB, B.v0)
        if top.end.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u0 + rB, B.v0 + rB), radius: CGFloat(rB),
                from: topEndPt, to: bTopLeftEnd
            )
        } else {
            let bLeftTop = pt(B.u0, B.v0 + rB)
            path.addLine(to: bLeftTop)
            if rB > 1e-4 {
                addSmallClockwiseArc(
                    to: &path, center: pt(B.u0 + rB, B.v0 + rB), radius: CGFloat(rB),
                    from: bLeftTop, to: bTopLeftEnd
                )
            }
        }

        // 5. Target outer perimeter (top -> right -> bottom).
        let bTopRightStart = pt(B.u1 - rB, B.v0)
        path.addLine(to: bTopRightStart)
        if rB > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u1 - rB, B.v0 + rB), radius: CGFloat(rB),
                from: bTopRightStart, to: pt(B.u1, B.v0 + rB)
            )
        }
        let bBottomRightStart = pt(B.u1, B.v1 - rB)
        path.addLine(to: bBottomRightStart)
        if rB > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u1 - rB, B.v1 - rB), radius: CGFloat(rB),
                from: bBottomRightStart, to: pt(B.u1 - rB, B.v1)
            )
        }
        let bBottomLeftStart = pt(B.u0 + rB, B.v1)
        path.addLine(to: bBottomLeftStart)

        // 6. Target bottom-left corner/wall to bottom neck start.
        let bottomStartPt = pt(bottom.start.u, bottom.start.v)
        if bottom.start.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(B.u0 + rB, B.v1 - rB), radius: CGFloat(rB),
                from: bBottomLeftStart, to: bottomStartPt
            )
        } else {
            if rB > 1e-4 {
                let bLeftBottom = pt(B.u0, B.v1 - rB)
                addSmallClockwiseArc(
                    to: &path, center: pt(B.u0 + rB, B.v1 - rB), radius: CGFloat(rB),
                    from: bBottomLeftStart, to: bLeftBottom
                )
            }
            path.addLine(to: bottomStartPt)
        }

        // 7. Bottom neck cubic Bézier (target -> source).
        let bottomEndPt = pt(bottom.end.u, bottom.end.v)
        path.addCurve(
            to: bottomEndPt,
            control1: pt(bottom.c1.u, bottom.c1.v),
            control2: pt(bottom.c2.u, bottom.c2.v)
        )

        // 8. Source bottom-right wall/corner back to source bottom edge.
        let aBottomRightEnd = pt(A.u1 - rA, A.v1)
        if bottom.end.onArc {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u1 - rA, A.v1 - rA), radius: CGFloat(rA),
                from: bottomEndPt, to: aBottomRightEnd
            )
        } else {
            let aRightBottom = pt(A.u1, A.v1 - rA)
            path.addLine(to: aRightBottom)
            if rA > 1e-4 {
                addSmallClockwiseArc(
                    to: &path, center: pt(A.u1 - rA, A.v1 - rA), radius: CGFloat(rA),
                    from: aRightBottom, to: aBottomRightEnd
                )
            }
        }

        // 9. Source outer perimeter (bottom -> left -> top-left) and close.
        let aBottomLeftStart = pt(A.u0 + rA, A.v1)
        path.addLine(to: aBottomLeftStart)
        if rA > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u0 + rA, A.v1 - rA), radius: CGFloat(rA),
                from: aBottomLeftStart, to: pt(A.u0, A.v1 - rA)
            )
        }
        let aTopLeftStart = pt(A.u0, A.v0 + rA)
        path.addLine(to: aTopLeftStart)
        if rA > 1e-4 {
            addSmallClockwiseArc(
                to: &path, center: pt(A.u0 + rA, A.v0 + rA), radius: CGFloat(rA),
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
