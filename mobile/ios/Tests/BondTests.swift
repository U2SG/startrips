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

        struct DockConfigJSON: Decodable {
            let D: Double
            let s: Double
            let rInMax: Double
            let rOutMax: Double

            var config: DockRadiiConfig {
                DockRadiiConfig(D: D, s: s, rInMax: rInMax, rOutMax: rOutMax)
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

        let tolerances: Tolerances
        let dockRadii: DockRadiiSection
        let stateSequences: [StateSequence]
        let overlap: [OverlapCase]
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
            var prevRIn = Double.infinity
            var prevROut = -Double.infinity
            var d = sweep.start
            while d <= sweep.end + 1e-9 {
                let result = try BondMath.computeDockRadii(d: d, config: sweep.config.config)
                XCTAssertTrue(result.rIn.isFinite, "\(sweep.id) finite rIn at d=\(d)")
                XCTAssertTrue(result.rOut.isFinite, "\(sweep.id) finite rOut at d=\(d)")
                XCTAssertLessThanOrEqual(result.rIn, prevRIn + tol, "\(sweep.id) non-increasing rIn at d=\(d)")
                XCTAssertGreaterThanOrEqual(result.rOut, prevROut - tol, "\(sweep.id) non-decreasing rOut at d=\(d)")
                XCTAssertLessThanOrEqual(abs(result.rIn * result.rOut), tol, "\(sweep.id) R_in*R_out=0 at d=\(d)")
                prevRIn = result.rIn
                prevROut = result.rOut
                d += sweep.step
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

    func testConfigDerivedFromNightFlightGeometry() throws {
        let circle = try BondConfig.fromControl(hitSize: NightFlight.hitTarget, cornerRadius: NightFlight.hitTarget / 2)
        let larger = try BondConfig.fromControl(hitSize: 56, cornerRadius: 28)
        XCTAssertEqual(circle.s, 0.48)
        XCTAssertGreaterThan(circle.D, 0)
        XCTAssertGreaterThan(circle.gBreak, circle.gBond)
        XCTAssertGreaterThan(larger.D, circle.D)
        XCTAssertGreaterThan(larger.rInMax, circle.rInMax)
        XCTAssertGreaterThan(larger.rOutMax, circle.rOutMax)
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

    private struct PathInspection {
        var allFinite = true
        var closeCount = 0
        var curveCount = 0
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
