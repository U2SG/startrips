import XCTest
import SwiftUI
@testable import Startrips

final class BondTests: XCTestCase {
    private struct BondFixtures: Decodable {
        struct Tolerances: Decodable {
            let radius: Double
            let progress: Double
            let overlap: Double
        }

        struct PointJSON: Decodable {
            let x: Double
            let y: Double

            var cgPoint: CGPoint { CGPoint(x: x, y: y) }
        }

        struct RectJSON: Decodable {
            let x: Double
            let y: Double
            let width: Double
            let height: Double

            var cgRect: CGRect {
                CGRect(x: x, y: y, width: width, height: height)
            }
        }

        struct DockConfigJSON: Decodable {
            let D: Double
            let s: Double
            let rInMax: Double
            let rCorner: Double

            var config: DockRadiiConfig {
                DockRadiiConfig(D: D, s: s, rInMax: rInMax, rCorner: rCorner)
            }
        }

        struct DockPointCase: Decodable {
            struct Expected: Decodable {
                let rIn: Double
                let rOut: Double
            }
            let id: String
            let description: String
            let d: Double
            let config: DockConfigJSON
            let expected: Expected
        }

        struct DockSweepCase: Decodable {
            let id: String
            let description: String
            let config: DockConfigJSON
            let start: Double
            let end: Double
            let step: Double
        }

        struct DockInvalidCase: Decodable {
            let id: String
            let d: Double
            let config: DockConfigJSON
        }

        struct DockRadiiSection: Decodable {
            let pointCases: [DockPointCase]
            let sweepCases: [DockSweepCase]
            let invalidConfigs: [DockInvalidCase]
        }

        struct StateConfigJSON: Decodable {
            let gBond: Double
            let gBreak: Double

            var config: BondStateConfig {
                BondStateConfig(gBond: gBond, gBreak: gBreak)
            }
        }

        struct StateStep: Decodable {
            let action: String
            let gap: Double?
            let expectedState: String
            let expectedProgress: Double
        }

        struct StateSequence: Decodable {
            let id: String
            let description: String
            let config: StateConfigJSON
            let steps: [StateStep]
        }

        struct OverlapCase: Decodable {
            let dpr: Double
            let expectedOverlap: Double
            let expectedDevicePixels: Int
        }

        struct ROutVariationCase: Decodable {
            let id: String
            let description: String
            let source: RectJSON
            let target: RectJSON
            let axis: String
            let gap: Double
            let gBreak: Double
            let sourceRadius: Double
            let targetRadius: Double
            let dpr: Double
            let D: Double
            let s: Double
            let rInMax: Double
            let rCornerLow: Double
            let rCornerHigh: Double
            let cornerProbe: PointJSON
            let minFacingArcRadius: Double
        }

        struct SplitContinuityCase: Decodable {
            let id: String
            let description: String
            let source: RectJSON
            let targetContact: RectJSON
            let axis: String
            let gBreak: Double
            let sourceRadius: Double
            let targetRadius: Double
            let dpr: Double
            let config: DockConfigJSON
            let gaps: [Double]
            let maxStepDelta: Double
        }

        struct TangentContinuityCase: Decodable {
            let id: String
            let description: String
            let source: RectJSON
            let targetContact: RectJSON
            let axis: String
            let gBreak: Double
            let sourceRadius: Double
            let targetRadius: Double
            let dpr: Double
            let config: DockConfigJSON
            let gaps: [Double]
            let maxAngleDegrees: Double
        }

        struct FullOutlineG1Case: Decodable {
            let id: String
            let description: String
            let source: RectJSON
            let targetContact: RectJSON
            let axis: String
            let gBreak: Double
            let sourceRadius: Double
            let targetRadius: Double
            let dpr: Double
            let config: DockConfigJSON
            let gaps: [Double]
            let maxAngleDegrees: Double
            let expectedFacingArcCount: Int
        }

        struct DegenerateEdgeContactCase: Decodable {
            let id: String
            let description: String
            let source: RectJSON
            let target: RectJSON
            let axis: String
            let gap: Double
            let gBreak: Double
            let sourceRadius: Double
            let targetRadius: Double
            let dpr: Double
            let config: DockConfigJSON
            let expectedBounds: RectJSON
            let maxArea: Double
            let insideProbes: [PointJSON]
            let outsideProbes: [PointJSON]
        }

        struct PathCasesSection: Decodable {
            let rOutVariation: ROutVariationCase
            let splitContinuity: SplitContinuityCase
            let tangentContinuity: TangentContinuityCase
            let fullOutlineG1: [FullOutlineG1Case]
            let degenerateEdgeContact: DegenerateEdgeContactCase
        }

        let tolerances: Tolerances
        let dockRadii: DockRadiiSection
        let stateSequences: [StateSequence]
        let overlap: [OverlapCase]
        let pathCases: PathCasesSection
    }

    private func loadSharedFixtures() throws -> BondFixtures {
        // Resolve directly from `#filePath` (`<repo>/mobile/ios/Tests/BondTests.swift`)
        // up to the repository root so XCTest and Vitest share the exact JSON source.
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let url = repoRoot.appendingPathComponent("src/motion/primitives/bond-fixtures.json")
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(BondFixtures.self, from: data)
    }

    func testSharedFixturesDockRadii() throws {
        let fixtures = try loadSharedFixtures()
        let tol = fixtures.tolerances.radius

        for testCase in fixtures.dockRadii.pointCases {
            let result = try BondMath.computeDockRadii(d: testCase.d, config: testCase.config.config)
            XCTAssertEqual(result.rIn, testCase.expected.rIn, accuracy: tol, "\(testCase.id) rIn")
            XCTAssertEqual(result.rOut, testCase.expected.rOut, accuracy: tol, "\(testCase.id) rOut")
        }

        for sweep in fixtures.dockRadii.sweepCases {
            var ds: [Double] = []
            var d = sweep.start
            while d < sweep.end - 1e-9 {
                ds.append(d)
                d += sweep.step
            }
            ds.append(sweep.end)

            var prevRIn: Double?
            var prevROut: Double?
            for sampleD in ds {
                let result = try BondMath.computeDockRadii(d: sampleD, config: sweep.config.config)
                XCTAssertTrue(result.rIn.isFinite, "\(sweep.id) finite rIn at d=\(sampleD)")
                XCTAssertTrue(result.rOut.isFinite, "\(sweep.id) finite rOut at d=\(sampleD)")
                if let prevIn = prevRIn, let prevOut = prevROut {
                    XCTAssertLessThan(result.rIn, prevIn, "\(sweep.id) strictly decreasing rIn at d=\(sampleD)")
                    XCTAssertGreaterThan(result.rOut, prevOut, "\(sweep.id) strictly increasing rOut at d=\(sampleD)")
                }
                let normalizedSum = result.rIn / sweep.config.rInMax + result.rOut / sweep.config.rCorner
                XCTAssertEqual(normalizedSum, 1.0, accuracy: tol, "\(sweep.id) cross-fade sum == 1 at d=\(sampleD)")
                prevRIn = result.rIn
                prevROut = result.rOut
            }
        }

        for invalid in fixtures.dockRadii.invalidConfigs {
            XCTAssertThrowsError(
                try BondMath.computeDockRadii(d: invalid.d, config: invalid.config.config),
                "\(invalid.id) should throw on invalid config"
            )
        }
    }

    func testSharedFixturesStateSequences() throws {
        let fixtures = try loadSharedFixtures()
        let tol = fixtures.tolerances.progress

        for seq in fixtures.stateSequences {
            var fsm = try BondStateMachine(config: seq.config.config)
            for (index, step) in seq.steps.enumerated() {
                let snap: BondSnapshot
                if step.action == "cancel" {
                    snap = fsm.cancel()
                } else {
                    let gap = try XCTUnwrap(step.gap, "\(seq.id) step \(index) missing gap")
                    snap = try fsm.update(gap: gap)
                }
                XCTAssertEqual(snap.state.rawValue, step.expectedState, "\(seq.id) step \(index) state")
                XCTAssertEqual(snap.progress, step.expectedProgress, accuracy: tol, "\(seq.id) step \(index) progress")
            }
        }
    }

    func testStateMachineUpdateConfigPreservesHysteresis() throws {
        var fsm = try BondStateMachine(config: BondStateConfig(gBond: 0, gBreak: 24))
        XCTAssertEqual(try fsm.update(gap: 0).state, .bonded)
        XCTAssertEqual(try fsm.update(gap: 14).state, .bonded)

        try fsm.updateConfig(BondStateConfig(gBond: 0, gBreak: 28))
        let stretched = try fsm.update(gap: 14)
        XCTAssertEqual(stretched.state, .bonded)
        XCTAssertEqual(stretched.progress, 0.5, accuracy: 1e-6)

        try fsm.updateConfig(BondStateConfig(gBond: 0, gBreak: 12))
        let broken = try fsm.update(gap: 14)
        XCTAssertEqual(broken.state, .detached)
        XCTAssertEqual(broken.progress, 0, accuracy: 1e-6)

        try fsm.updateConfig(BondStateConfig(gBond: 0, gBreak: 32))
        XCTAssertEqual(try fsm.update(gap: 10).state, .detached)
    }

    func testSharedFixturesOverlap() throws {
        let fixtures = try loadSharedFixtures()
        let tol = fixtures.tolerances.overlap

        for item in fixtures.overlap {
            let overlap = try BondMath.computeContactOverlap(dpr: item.dpr)
            XCTAssertEqual(overlap, item.expectedOverlap, accuracy: tol, "overlap for dpr=\(item.dpr)")
            let devicePixels = overlap * item.dpr
            XCTAssertEqual(devicePixels, Double(item.expectedDevicePixels), accuracy: tol, "device px for dpr=\(item.dpr)")
        }

        XCTAssertThrowsError(try BondMath.computeContactOverlap(dpr: 0))
        XCTAssertThrowsError(try BondMath.computeContactOverlap(dpr: -1))
        XCTAssertThrowsError(try BondMath.computeContactOverlap(dpr: .nan))
    }

    func testSharedFixturesROutVariationSplitContinuityAndG1Tangents() throws {
        let fixtures = try loadSharedFixtures()
        let canvas = CGRect(x: 0, y: 0, width: 400, height: 400)

        // PATH-ROUT-01: rCorner=0 vs rCorner=22 past split must alter facing corners and path.
        let rOutCase = fixtures.pathCases.rOutVariation
        let axis = try XCTUnwrap(BondAxis(rawValue: rOutCase.axis))
        let progress = CGFloat(rOutCase.gap / rOutCase.gBreak)
        let dockLow = try BondMath.computeDockRadii(
            d: rOutCase.gap,
            config: DockRadiiConfig(D: rOutCase.D, s: rOutCase.s, rInMax: rOutCase.rInMax, rCorner: rOutCase.rCornerLow)
        )
        let dockHigh = try BondMath.computeDockRadii(
            d: rOutCase.gap,
            config: DockRadiiConfig(D: rOutCase.D, s: rOutCase.s, rInMax: rOutCase.rInMax, rCorner: rOutCase.rCornerHigh)
        )
        XCTAssertGreaterThanOrEqual(dockHigh.rOut, rOutCase.minFacingArcRadius)

        let shapeLow = BondShape(
            source: rOutCase.source.cgRect, target: rOutCase.target.cgRect, axis: axis,
            bonded: true, progress: progress,
            sourceRadius: CGFloat(rOutCase.sourceRadius), targetRadius: CGFloat(rOutCase.targetRadius),
            dockRadii: dockLow, displayScale: CGFloat(rOutCase.dpr)
        )
        let shapeHigh = BondShape(
            source: rOutCase.source.cgRect, target: rOutCase.target.cgRect, axis: axis,
            bonded: true, progress: progress,
            sourceRadius: CGFloat(rOutCase.sourceRadius), targetRadius: CGFloat(rOutCase.targetRadius),
            dockRadii: dockHigh, displayScale: CGFloat(rOutCase.dpr)
        )

        let pathLow = shapeLow.path(in: canvas)
        let pathHigh = shapeHigh.path(in: canvas)
        XCTAssertTrue(inspect(path: pathLow).allFinite)
        XCTAssertTrue(inspect(path: pathHigh).allFinite)
        XCTAssertNotEqual(pathLow.cgPath, pathHigh.cgPath, "\(rOutCase.id) paths must differ")
        // Corner probe sits inside the sharp rOut=0 facing corner and outside the rounded rOut>0 arc.
        XCTAssertTrue(pathLow.contains(rOutCase.cornerProbe.cgPoint), "\(rOutCase.id) sharp corner encloses probe")
        XCTAssertFalse(pathHigh.contains(rOutCase.cornerProbe.cgPoint), "\(rOutCase.id) rounded rOut corner trims probe")

        // PATH-HANDOFF-01: rIn -> 0 -> rOut sweep across t=s has no jump.
        let contCase = fixtures.pathCases.splitContinuity
        let contAxis = try XCTUnwrap(BondAxis(rawValue: contCase.axis))
        var prevTop: BondCubicSegment?

        for gap in contCase.gaps {
            let target = contCase.targetContact.cgRect.offsetBy(dx: CGFloat(gap), dy: 0)
            let dock = try BondMath.computeDockRadii(d: gap, config: contCase.config.config)
            let shape = BondShape(
                source: contCase.source.cgRect, target: target, axis: contAxis,
                bonded: true, progress: CGFloat(gap / contCase.gBreak),
                sourceRadius: CGFloat(contCase.sourceRadius), targetRadius: CGFloat(contCase.targetRadius),
                dockRadii: dock, displayScale: CGFloat(contCase.dpr)
            )
            let path = shape.path(in: canvas)
            XCTAssertTrue(inspect(path: path).allFinite)
            let top = try XCTUnwrap(shape.neckGeometry()).top
            if let prev = prevTop {
                let dp0 = hypot(Double(top.p0.x - prev.p0.x), Double(top.p0.y - prev.p0.y))
                let dp3 = hypot(Double(top.p3.x - prev.p3.x), Double(top.p3.y - prev.p3.y))
                let dMid = hypot(Double(top.midpoint.x - prev.midpoint.x), Double(top.midpoint.y - prev.midpoint.y))
                XCTAssertLessThanOrEqual(dp0, contCase.maxStepDelta, "\(contCase.id) continuous p0 at gap=\(gap)")
                XCTAssertLessThanOrEqual(dp3, contCase.maxStepDelta, "\(contCase.id) continuous p3 at gap=\(gap)")
                XCTAssertLessThanOrEqual(dMid, contCase.maxStepDelta, "\(contCase.id) continuous midpoint at gap=\(gap)")
            }
            prevTop = top
        }

        // PATH-G1-01: all four neck endpoints match their attached boundary tangents within < 1 deg.
        let g1Case = fixtures.pathCases.tangentContinuity
        let g1Axis = try XCTUnwrap(BondAxis(rawValue: g1Case.axis))

        for gap in g1Case.gaps {
            let target = g1Case.targetContact.cgRect.offsetBy(dx: CGFloat(gap), dy: 0)
            let dock = try BondMath.computeDockRadii(d: gap, config: g1Case.config.config)
            let shape = BondShape(
                source: g1Case.source.cgRect, target: target, axis: g1Axis,
                bonded: true, progress: CGFloat(gap / g1Case.gBreak),
                sourceRadius: CGFloat(g1Case.sourceRadius), targetRadius: CGFloat(g1Case.targetRadius),
                dockRadii: dock, displayScale: CGFloat(g1Case.dpr)
            )
            let path = shape.path(in: canvas)
            let neck = try XCTUnwrap(shape.neckGeometry(), "\(g1Case.id) neck at gap=\(gap)")
            let segments = extractTangentSegments(from: path)

            for (label, targetCubic) in [("top", neck.top), ("bottom", neck.bottom)] {
                let matchIndex = try XCTUnwrap(
                    segments.firstIndex { seg in
                        guard let c1 = seg.c1, let c2 = seg.c2 else { return false }
                        return distance(seg.p0, targetCubic.p0) < 1e-3
                            && distance(seg.p3, targetCubic.p3) < 1e-3
                            && distance(c1, targetCubic.c1) < 1e-3
                            && distance(c2, targetCubic.c2) < 1e-3
                    },
                    "\(g1Case.id) locate \(label) neck cubic in rendered path at gap=\(gap)"
                )
                let prev = segments[(matchIndex - 1 + segments.count) % segments.count]
                let cubic = segments[matchIndex]
                let next = segments[(matchIndex + 1) % segments.count]
                let startAngle = angleDegrees(prev.endTangent, cubic.startTangent)
                let endAngle = angleDegrees(cubic.endTangent, next.startTangent)
                XCTAssertLessThan(startAngle, g1Case.maxAngleDegrees, "\(g1Case.id) \(label) start angle at gap=\(gap)")
                XCTAssertLessThan(endAngle, g1Case.maxAngleDegrees, "\(g1Case.id) \(label) end angle at gap=\(gap)")
            }
        }

        // PATH-OUTLINE-G1-*: whole closed outline G1 everywhere with positive facing convex corner radius over (0, gBreak).
        for outlineCase in fixtures.pathCases.fullOutlineG1 {
            let outlineAxis = try XCTUnwrap(BondAxis(rawValue: outlineCase.axis))
            let srcRect = outlineCase.source.cgRect
            let sharpSourceVertices: [CGPoint] = outlineCase.sourceRadius == 0
                ? [
                    CGPoint(x: srcRect.minX, y: srcRect.minY),
                    CGPoint(x: srcRect.maxX, y: srcRect.minY),
                    CGPoint(x: srcRect.maxX, y: srcRect.maxY),
                    CGPoint(x: srcRect.minX, y: srcRect.maxY),
                ]
                : []
            func isSharpSourceVertex(_ pt: CGPoint) -> Bool {
                sharpSourceVertices.contains { distance($0, pt) < 1e-2 }
            }

            for gap in outlineCase.gaps {
                let target = outlineCase.targetContact.cgRect.offsetBy(dx: CGFloat(gap), dy: 0)
                let dock = try BondMath.computeDockRadii(d: gap, config: outlineCase.config.config)
                XCTAssertGreaterThan(dock.rOut, 0, "\(outlineCase.id) dock.rOut > 0 at gap=\(gap)")

                let shape = BondShape(
                    source: srcRect, target: target, axis: outlineAxis,
                    bonded: true, progress: CGFloat(gap / outlineCase.gBreak),
                    sourceRadius: CGFloat(outlineCase.sourceRadius), targetRadius: CGFloat(outlineCase.targetRadius),
                    dockRadii: dock, displayScale: CGFloat(outlineCase.dpr)
                )
                let path = shape.path(in: canvas)
                let inspection = inspect(path: path)
                XCTAssertTrue(inspection.allFinite, "\(outlineCase.id) finite at gap=\(gap)")
                XCTAssertEqual(inspection.closeCount, 1, "\(outlineCase.id) single closed outline at gap=\(gap)")

                let neck = try XCTUnwrap(shape.neckGeometry(), "\(outlineCase.id) neck at gap=\(gap)")
                let segments = extractTangentSegments(from: path)
                XCTAssertGreaterThan(segments.count, 2, "\(outlineCase.id) segments at gap=\(gap)")

                for idx in 0..<segments.count {
                    let cur = segments[idx]
                    let next = segments[(idx + 1) % segments.count]
                    if cur.c1 == nil && next.c1 == nil && isSharpSourceVertex(cur.p3) {
                        continue
                    }
                    let turn = angleDegrees(cur.endTangent, next.startTangent)
                    XCTAssertLessThan(
                        turn,
                        outlineCase.maxAngleDegrees,
                        "\(outlineCase.id) G1 turn at gap=\(gap) join#\(idx)"
                    )
                }

                func matchNeckIndex(_ targetCubic: BondCubicSegment, label: String) throws -> Int {
                    try XCTUnwrap(
                        segments.firstIndex { seg in
                            guard let c1 = seg.c1, let c2 = seg.c2 else { return false }
                            return distance(seg.p0, targetCubic.p0) < 1e-3
                                && distance(seg.p3, targetCubic.p3) < 1e-3
                                && distance(c1, targetCubic.c1) < 1e-3
                                && distance(c2, targetCubic.c2) < 1e-3
                        },
                        "\(outlineCase.id) locate \(label) neck cubic at gap=\(gap)"
                    )
                }

                let topIdx = try matchNeckIndex(neck.top, label: "top")
                let botIdx = try matchNeckIndex(neck.bottom, label: "bottom")

                func findAdjacentArcRadius(from startIdx: Int, step: Int) -> Double? {
                    for offset in 1...2 {
                        let seg = segments[(startIdx + step * offset + segments.count) % segments.count]
                        if seg.c1 != nil {
                            return inferredArcRadius(for: seg)
                        }
                    }
                    return nil
                }

                var facingRadii: [Double] = []
                if outlineCase.sourceRadius > 0 {
                    facingRadii.append(try XCTUnwrap(findAdjacentArcRadius(from: topIdx, step: -1), "\(outlineCase.id) source top facing arc at gap=\(gap)"))
                    facingRadii.append(try XCTUnwrap(findAdjacentArcRadius(from: botIdx, step: 1), "\(outlineCase.id) source bottom facing arc at gap=\(gap)"))
                }
                if outlineCase.targetRadius > 0 {
                    facingRadii.append(try XCTUnwrap(findAdjacentArcRadius(from: topIdx, step: 1), "\(outlineCase.id) target top facing arc at gap=\(gap)"))
                    facingRadii.append(try XCTUnwrap(findAdjacentArcRadius(from: botIdx, step: -1), "\(outlineCase.id) target bottom facing arc at gap=\(gap)"))
                }
                XCTAssertEqual(facingRadii.count, outlineCase.expectedFacingArcCount, "\(outlineCase.id) facing arc count at gap=\(gap)")
                for r in facingRadii {
                    XCTAssertGreaterThan(r, 0, "\(outlineCase.id) facing convex corner radius > 0 at gap=\(gap)")
                }
            }
        }

        // PATH-DEGEN-01: docked 24x272 left edge + 44px orb with rInMax=0 must preserve true edge+orb union.
        let degenCase = fixtures.pathCases.degenerateEdgeContact
        let degenAxis = try XCTUnwrap(BondAxis(rawValue: degenCase.axis))
        let degenDock = try BondMath.computeDockRadii(d: degenCase.gap, config: degenCase.config.config)
        let degenShape = BondShape(
            source: degenCase.source.cgRect, target: degenCase.target.cgRect, axis: degenAxis,
            bonded: true, progress: CGFloat(degenCase.gap / degenCase.gBreak),
            sourceRadius: CGFloat(degenCase.sourceRadius), targetRadius: CGFloat(degenCase.targetRadius),
            dockRadii: degenDock, displayScale: CGFloat(degenCase.dpr)
        )
        let degenPath = degenShape.path(in: canvas)
        let degenInspection = inspect(path: degenPath)
        XCTAssertTrue(degenInspection.allFinite, "\(degenCase.id) all coordinates finite")
        XCTAssertEqual(degenInspection.closeCount, 1, "\(degenCase.id) single closed union subpath")

        let expectedRect = degenCase.expectedBounds.cgRect
        let bounds = degenPath.boundingRect
        XCTAssertEqual(Double(bounds.minX), Double(expectedRect.minX), accuracy: 0.1, "\(degenCase.id) minX")
        XCTAssertEqual(Double(bounds.minY), Double(expectedRect.minY), accuracy: 0.1, "\(degenCase.id) minY")
        XCTAssertEqual(Double(bounds.width), Double(expectedRect.width), accuracy: 0.1, "\(degenCase.id) width")
        XCTAssertEqual(Double(bounds.height), Double(expectedRect.height), accuracy: 0.1, "\(degenCase.id) height")

        for probe in degenCase.insideProbes {
            XCTAssertTrue(degenPath.contains(probe.cgPoint), "\(degenCase.id) inside probe (\(probe.x), \(probe.y))")
        }
        for probe in degenCase.outsideProbes {
            XCTAssertFalse(degenPath.contains(probe.cgPoint), "\(degenCase.id) outside probe (\(probe.x), \(probe.y))")
        }

        let step = 2.0
        var hitCount = 0
        var sx = Double(expectedRect.minX) + step / 2
        while sx < Double(expectedRect.maxX) {
            var sy = Double(expectedRect.minY) + step / 2
            while sy < Double(expectedRect.maxY) {
                if degenPath.contains(CGPoint(x: sx, y: sy)) {
                    hitCount += 1
                }
                sy += step
            }
            sx += step
        }
        let sampledArea = Double(hitCount) * step * step
        XCTAssertGreaterThan(sampledArea, 8000, "\(degenCase.id) sampled area covers edge + orb")
        XCTAssertLessThanOrEqual(sampledArea, degenCase.maxArea, "\(degenCase.id) sampled area excludes empty bounding box")
    }

    func testConfigDerivedFromNightFlightGeometry() throws {
        let circle = try BondConfig.fromControl(hitSize: NightFlight.hitTarget, cornerRadius: NightFlight.hitTarget / 2)
        let larger = try BondConfig.fromControl(hitSize: 56, cornerRadius: 28)
        XCTAssertEqual(circle.s, 0.48)
        XCTAssertGreaterThan(circle.D, 0)
        XCTAssertGreaterThan(circle.gBreak, circle.gBond)
        XCTAssertGreaterThan(larger.D, circle.D)
        XCTAssertGreaterThan(larger.rInMax, circle.rInMax)
        XCTAssertEqual(circle.rCorner, 22, accuracy: 1e-6)
        XCTAssertEqual(larger.rCorner, 28, accuracy: 1e-6)
        XCTAssertGreaterThan(larger.gBreak, circle.gBreak)
    }

    func testBondShapePathIsClosedFiniteAndNarrowsMonotonically() throws {
        let cfg = BondConfig.nightFlightCircle
        let samples: [Double] = [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95, 0.99]

        for axis in BondAxis.allCases {
            let source = axis == .x
                ? CGRect(x: 40, y: 100, width: 96, height: 44)
                : CGRect(x: 100, y: 40, width: 44, height: 96)
            var prevWidth = Double.infinity

            for p in samples {
                let gap = p * cfg.gBreak
                let target = axis == .x
                    ? CGRect(x: source.maxX + gap, y: 100, width: 44, height: 44)
                    : CGRect(x: 100, y: source.maxY + gap, width: 44, height: 44)
                let dock = try BondMath.computeDockRadii(d: gap, config: cfg.dockConfig)
                var shape = BondShape(
                    source: source, target: target, axis: axis, bonded: true,
                    progress: CGFloat(p), sourceRadius: 22, targetRadius: 22,
                    dockRadii: dock, displayScale: 2
                )
                XCTAssertEqual(shape.animatableData, CGFloat(p), accuracy: 1e-6)
                shape.animatableData = CGFloat(p)

                let path = shape.path(in: CGRect(x: 0, y: 0, width: 400, height: 400))
                let inspection = inspect(path: path)
                XCTAssertTrue(inspection.allFinite, "finite coordinates for axis \(axis) p=\(p)")
                XCTAssertEqual(inspection.closeCount, 1, "single closed merged subpath for axis \(axis) p=\(p)")
                XCTAssertGreaterThanOrEqual(inspection.curveCount, 2, "path contains neck curves for axis \(axis) p=\(p)")

                let neck = try XCTUnwrap(shape.neckGeometry(), "neck geometry for axis \(axis) p=\(p)")
                XCTAssertTrue(path.contains(neck.waistCenter), "merged path encloses neck waist at p=\(p)")
                let width = Double(neck.waistWidth)
                XCTAssertGreaterThan(width, 0, "positive neck width at p=\(p)")
                XCTAssertLessThan(width, prevWidth, "strictly narrowing neck width at p=\(p)")
                prevWidth = width
            }
        }
    }

    func testBondShapeDetachedHasTwoClosedSubpaths() {
        let source = CGRect(x: 40, y: 100, width: 96, height: 44)
        let target = CGRect(x: 180, y: 100, width: 44, height: 44)
        let shape = BondShape(
            source: source, target: target, axis: .x, bonded: false,
            progress: 0, sourceRadius: 22, targetRadius: 22, displayScale: 2
        )
        let path = shape.path(in: CGRect(x: 0, y: 0, width: 400, height: 400))
        let inspection = inspect(path: path)
        XCTAssertTrue(inspection.allFinite)
        XCTAssertEqual(inspection.closeCount, 2)
        XCTAssertNil(shape.neckGeometry())
        XCTAssertFalse(path.contains(CGPoint(x: 158, y: 122)), "detached gap is not filled")
    }

    func testDegenerateOverlappingAndBottomEdgeContactPreserveSilhouette() throws {
        let canvas = CGRect(x: 0, y: 0, width: 400, height: 400)
        let zeroDock = try BondMath.computeDockRadii(
            d: 0,
            config: DockRadiiConfig(D: 35.2, s: 0.48, rInMax: 0, rCorner: 22)
        )

        // Negative overlap (-4px) on left edge with rInMax=0.
        let leftShape = BondShape(
            source: CGRect(x: 0, y: 24, width: 24, height: 272),
            target: CGRect(x: 20, y: 138, width: 44, height: 44),
            axis: .x, bonded: true, progress: 0,
            sourceRadius: 0, targetRadius: 22, dockRadii: zeroDock, displayScale: 2
        )
        let leftPath = leftShape.path(in: canvas)
        let leftInspect = inspect(path: leftPath)
        XCTAssertTrue(leftInspect.allFinite)
        XCTAssertEqual(leftInspect.closeCount, 1)
        XCTAssertFalse(leftPath.contains(CGPoint(x: 40, y: 60)))
        XCTAssertFalse(leftPath.contains(CGPoint(x: 40, y: 260)))
        XCTAssertTrue(leftPath.contains(CGPoint(x: 12, y: 60)))
        XCTAssertTrue(leftPath.contains(CGPoint(x: 42, y: 160)))

        // Bottom edge (Y axis, dir=-1) docked with rInMax=0.
        let bottomShape = BondShape(
            source: CGRect(x: 24, y: 296, width: 272, height: 24),
            target: CGRect(x: 138, y: 252, width: 44, height: 44),
            axis: .y, bonded: true, progress: 0,
            sourceRadius: 0, targetRadius: 22, dockRadii: zeroDock, displayScale: 2
        )
        let bottomPath = bottomShape.path(in: canvas)
        let bottomInspect = inspect(path: bottomPath)
        XCTAssertTrue(bottomInspect.allFinite)
        XCTAssertEqual(bottomInspect.closeCount, 1)
        XCTAssertFalse(bottomPath.contains(CGPoint(x: 60, y: 270)))
        XCTAssertFalse(bottomPath.contains(CGPoint(x: 260, y: 270)))
        XCTAssertTrue(bottomPath.contains(CGPoint(x: 60, y: 308)))
        XCTAssertTrue(bottomPath.contains(CGPoint(x: 160, y: 274)))
    }

    private struct PathInspection {
        var allFinite = true
        var closeCount = 0
        var curveCount = 0
    }

    private struct TangentSegment {
        let p0: CGPoint
        let c1: CGPoint?
        let c2: CGPoint?
        let p3: CGPoint
        let startTangent: CGVector
        let endTangent: CGVector
    }

    private func distance(_ a: CGPoint, _ b: CGPoint) -> Double {
        hypot(Double(b.x - a.x), Double(b.y - a.y))
    }

    private func unitVector(dx: CGFloat, dy: CGFloat) -> CGVector? {
        let len = hypot(Double(dx), Double(dy))
        guard len > 1e-9 else { return nil }
        return CGVector(dx: Double(dx) / len, dy: Double(dy) / len)
    }

    private func angleDegrees(_ a: CGVector, _ b: CGVector) -> Double {
        let dot = min(1.0, max(-1.0, Double(a.dx * b.dx + a.dy * b.dy)))
        return acos(dot) * 180.0 / .pi
    }

    private func inferredArcRadius(for seg: TangentSegment) -> Double? {
        guard seg.c1 != nil, seg.c2 != nil else { return nil }
        let chord = distance(seg.p0, seg.p3)
        let deltaRad = angleDegrees(seg.startTangent, seg.endTangent) * .pi / 180.0
        guard chord > 1e-6, deltaRad > 1e-4 else { return nil }
        return chord / (2.0 * sin(deltaRad / 2.0))
    }

    private func extractTangentSegments(from path: Path) -> [TangentSegment] {
        var result: [TangentSegment] = []
        var current = CGPoint.zero
        path.forEach { element in
            switch element {
            case .move(let to):
                current = to
            case .line(let to):
                if let t = unitVector(dx: to.x - current.x, dy: to.y - current.y), distance(current, to) > 1e-6 {
                    result.append(TangentSegment(p0: current, c1: nil, c2: nil, p3: to, startTangent: t, endTangent: t))
                }
                current = to
            case .quadCurve(let to, let control):
                if let t0 = unitVector(dx: control.x - current.x, dy: control.y - current.y),
                   let t1 = unitVector(dx: to.x - control.x, dy: to.y - control.y) {
                    result.append(TangentSegment(p0: current, c1: control, c2: control, p3: to, startTangent: t0, endTangent: t1))
                }
                current = to
            case .curve(let to, let c1, let c2):
                if let t0 = unitVector(dx: c1.x - current.x, dy: c1.y - current.y),
                   let t1 = unitVector(dx: to.x - c2.x, dy: to.y - c2.y) {
                    result.append(TangentSegment(p0: current, c1: c1, c2: c2, p3: to, startTangent: t0, endTangent: t1))
                }
                current = to
            case .closeSubpath:
                break
            }
        }
        return result
    }

    private func inspect(path: Path) -> PathInspection {
        var result = PathInspection()
        func check(_ pt: CGPoint) {
            if !pt.x.isFinite || !pt.y.isFinite { result.allFinite = false }
        }
        path.forEach { element in
            switch element {
            case .move(let to):
                check(to)
            case .line(let to):
                check(to)
            case .quadCurve(let to, let control):
                check(to); check(control)
            case .curve(let to, let c1, let c2):
                check(to); check(c1); check(c2)
                result.curveCount += 1
            case .closeSubpath:
                result.closeCount += 1
            }
        }
        return result
    }
}
