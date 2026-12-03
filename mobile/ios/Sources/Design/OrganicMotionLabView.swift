#if DEBUG
import SwiftUI

/// DEBUG-only verification screen for `#6 press` and `#7 bond` launched via `-organic-motion-lab`.
/// Wrapped completely in `#if DEBUG` so Release builds carry zero footprint.
struct OrganicMotionLabView: View {
    private enum LabVariant: String, CaseIterable, Identifiable {
        case pill = "Pill (X)"
        case edge = "Left edge (X)"
        case bottomEdge = "Bottom (Y)"

        var id: String { rawValue }
        var axis: BondAxis { self == .bottomEdge ? .y : .x }
        var dragSign: CGFloat { self == .bottomEdge ? -1 : 1 }
    }

    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var variant: LabVariant = .pill
    @State private var config: BondConfig = .nightFlightCircle
    @State private var fsm: BondStateMachine = {
        var machine = try! BondStateMachine(config: BondConfig.nightFlightCircle.stateConfig)
        _ = try? machine.update(gap: 0)
        return machine
    }()
    @State private var offset: CGFloat = 0
    @State private var dragStartOffset: CGFloat? = nil
    @State private var bonded: Bool = true
    @State private var progress: CGFloat = 0
    @State private var dockGeneration: Int = 0
    @State private var slowMotion: Bool = false
    @State private var showOutline: Bool = false

    private var releaseAnimation: Animation {
        let base = NightFlight.motion(NightFlight.gentle, reduceMotion: reduceMotion)
        return slowMotion ? base.speed(0.2) : base
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NightFlight.grid(5)) {
                header
                pressSection
                bondSection
                readoutSection
                controlsSection
            }
            .padding(NightFlight.edge)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .background(NightFlight.background.ignoresSafeArea())
        .accessibilityIdentifier("organic-motion-lab")
        .onChange(of: variant) { _, _ in resetStage(animated: false) }
        .onChange(of: config.gBreak) { _, _ in rebuildStateMachine() }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: NightFlight.grid(1)) {
            Text("STARTRIPS · DEBUG LAB")
                .font(.caption.weight(.semibold))
                .tracking(1.4)
                .foregroundStyle(NightFlight.accent)
            Text("Organic Motion Lab")
                .font(NightFlight.serif(.title))
                .foregroundStyle(NightFlight.ink)
            Text("Verify #6 press and #7 single-surface glass bond over high-contrast imagery.")
                .font(.footnote)
                .foregroundStyle(NightFlight.muted)
        }
    }

    private var pressSection: some View {
        VStack(alignment: .leading, spacing: NightFlight.grid(2)) {
            Text("#6 Press — Night Flight Surfaces")
                .font(.headline)
                .foregroundStyle(NightFlight.ink)
            ZStack {
                busyBackground
                VStack(spacing: NightFlight.grid(3)) {
                    HStack(spacing: NightFlight.grid(3)) {
                        pressIcon("plus", label: "Add")
                        pressIcon("play.fill", label: "Play")
                        pressIcon("star", label: "Favorite")
                        pressIcon("arrow.clockwise", label: "Refresh")
                        pressIcon("plus", label: "Disabled")
                            .disabled(true)
                    }
                    Button("Night Flight Pill") {}
                        .buttonStyle(NightFlightPillButtonStyle(prominent: false))
                        .frame(maxWidth: 220)
                }
                .padding(.vertical, NightFlight.grid(4))
            }
            .frame(height: 156)
            .clipShape(RoundedRectangle(cornerRadius: NightFlight.radiusSmall, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: NightFlight.radiusSmall, style: .continuous)
                    .strokeBorder(NightFlight.stroke, lineWidth: 1)
            )
        }
    }

    private func pressIcon(_ symbol: String, label: String) -> some View {
        Button {} label: {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .foregroundStyle(NightFlight.ink)
                .frame(width: NightFlight.hitTarget, height: NightFlight.hitTarget)
                .nightFlightSurface(Circle())
                .contentShape(Circle())
        }
        .buttonStyle(NightFlightPressStyle())
        .accessibilityLabel(label)
    }

    private var bondSection: some View {
        VStack(alignment: .leading, spacing: NightFlight.grid(3)) {
            Text("#7 Bond — Single-Surface Glass")
                .font(.headline)
                .foregroundStyle(NightFlight.ink)

            Picker("Variant", selection: $variant) {
                ForEach(LabVariant.allCases) { item in
                    Text(item.rawValue).tag(item)
                }
            }
            .pickerStyle(.segmented)

            GeometryReader { proxy in
                let geom = stageGeometry(in: proxy.size)
                let gap = Double(offset)
                let dock = (try? BondMath.computeDockRadii(d: gap, config: config.dockConfig))
                    ?? DockRadii(rIn: 0, rOut: config.rOutMax)
                let renderBonded = reduceMotion ? (bonded && offset <= 0.5) : bonded
                let renderProgress: CGFloat = reduceMotion ? 0 : progress
                let currentTarget = targetRect(contact: geom.contactTarget, offset: offset)
                let shape = BondShape(
                    source: geom.source,
                    target: renderBonded ? geom.contactTarget : currentTarget,
                    axis: variant.axis,
                    bonded: renderBonded,
                    progress: renderProgress,
                    sourceRadius: geom.sourceRadius,
                    targetRadius: geom.targetRadius,
                    dockRadii: dock,
                    dockConfig: renderBonded ? config.dockConfig : nil,
                    displayScale: displayScale,
                    travelSpan: renderBonded ? CGFloat(config.gBreak) : nil,
                    travelDirection: variant.dragSign
                )

                ZStack {
                    busyBackground

                    if renderBonded {
                        BondGlassSurface(shape: shape)
                        if showOutline {
                            shape
                                .stroke(NightFlight.accent, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                                .allowsHitTesting(false)
                        }
                    } else {
                        unbondedSourceView(geom: geom, showOutline: showOutline)
                        unbondedTargetView(rect: currentTarget, showOutline: showOutline)
                    }

                    // Source label sits cleanly over the single merged glass surface.
                    if variant == .pill {
                        Text("SOURCE")
                            .font(.caption2.weight(.semibold))
                            .tracking(1)
                            .foregroundStyle(NightFlight.ink)
                            .position(x: geom.source.midX, y: geom.source.midY)
                            .allowsHitTesting(false)
                    }

                    // Interactive orb hit area and glyph (surface comes from BondGlassSurface while bonded).
                    Image(systemName: "line.3.horizontal")
                        .font(.body.weight(.medium))
                        .foregroundStyle(NightFlight.ink)
                        .frame(width: NightFlight.hitTarget, height: NightFlight.hitTarget)
                        .contentShape(Circle())
                        .position(x: currentTarget.midX, y: currentTarget.midY)
                        .gesture(
                            DragGesture(minimumDistance: 0)
                                .onChanged { value in
                                    if dragStartOffset == nil {
                                        dockGeneration += 1
                                        dragStartOffset = offset
                                    }
                                    let base = dragStartOffset ?? 0
                                    let delta = variant.axis == .x
                                        ? value.translation.width * variant.dragSign
                                        : value.translation.height * variant.dragSign
                                    let next = min(geom.maxTravel, max(-6, base + delta))
                                    applyOffset(next)
                                }
                                .onEnded { _ in
                                    dragStartOffset = nil
                                    let detachedRest = min(geom.maxTravel, max(CGFloat(config.gBreak) + 28, 64))
                                    if bonded {
                                        withAnimation(releaseAnimation) {
                                            offset = 0
                                            progress = 0
                                        }
                                        _ = try? fsm.update(gap: 0)
                                    } else {
                                        withAnimation(releaseAnimation) {
                                            offset = detachedRest
                                            progress = 0
                                        }
                                        _ = try? fsm.update(gap: Double(detachedRest))
                                    }
                                }
                        )
                        .accessibilityIdentifier("organic-motion-lab.orb")
                }
            }
            .frame(height: 240)
            .clipShape(RoundedRectangle(cornerRadius: NightFlight.radiusSmall, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: NightFlight.radiusSmall, style: .continuous)
                    .strokeBorder(NightFlight.stroke, lineWidth: 1)
            )
        }
    }

    private struct StageGeometry {
        let source: CGRect
        let contactTarget: CGRect
        let sourceRadius: CGFloat
        let targetRadius: CGFloat
        let maxTravel: CGFloat
    }

    private func stageGeometry(in size: CGSize) -> StageGeometry {
        let hit = NightFlight.hitTarget
        switch variant {
        case .pill:
            let source = CGRect(x: 36, y: (size.height - hit) / 2, width: 100, height: hit)
            let contact = CGRect(x: source.maxX, y: source.minY, width: hit, height: hit)
            return StageGeometry(
                source: source,
                contactTarget: contact,
                sourceRadius: hit / 2,
                targetRadius: hit / 2,
                maxTravel: max(72, size.width - contact.maxX - 16)
            )
        case .edge:
            let source = CGRect(x: 0, y: 18, width: 22, height: max(80, size.height - 36))
            let contact = CGRect(x: source.maxX, y: (size.height - hit) / 2, width: hit, height: hit)
            return StageGeometry(
                source: source,
                contactTarget: contact,
                sourceRadius: 0,
                targetRadius: hit / 2,
                maxTravel: max(72, size.width - contact.maxX - 16)
            )
        case .bottomEdge:
            let source = CGRect(x: 18, y: size.height - 22, width: max(80, size.width - 36), height: 22)
            let contact = CGRect(x: (size.width - hit) / 2, y: source.minY - hit, width: hit, height: hit)
            return StageGeometry(
                source: source,
                contactTarget: contact,
                sourceRadius: 0,
                targetRadius: hit / 2,
                maxTravel: max(72, contact.minY - 16)
            )
        }
    }

    private func targetRect(contact: CGRect, offset: CGFloat) -> CGRect {
        switch variant.axis {
        case .x: return contact.offsetBy(dx: offset * variant.dragSign, dy: 0)
        case .y: return contact.offsetBy(dx: 0, dy: offset * variant.dragSign)
        }
    }

    @ViewBuilder
    private func unbondedSourceView(geom: StageGeometry, showOutline: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: geom.sourceRadius, style: .circular)
        Color.clear
            .frame(width: geom.source.width, height: geom.source.height)
            .nightFlightSurface(shape)
            .overlay {
                if showOutline {
                    shape.stroke(NightFlight.accent, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                }
            }
            .position(x: geom.source.midX, y: geom.source.midY)
            .allowsHitTesting(false)
    }

    @ViewBuilder
    private func unbondedTargetView(rect: CGRect, showOutline: Bool) -> some View {
        Color.clear
            .frame(width: rect.width, height: rect.height)
            .nightFlightSurface(Circle())
            .overlay {
                if showOutline {
                    Circle().stroke(NightFlight.accent, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                }
            }
            .position(x: rect.midX, y: rect.midY)
            .allowsHitTesting(false)
    }

    private func applyOffset(_ next: CGFloat) {
        offset = next
        if let snap = try? fsm.update(gap: Double(next)) {
            bonded = snap.state == .bonded
            progress = CGFloat(snap.progress)
        }
    }

    private func rebuildStateMachine() {
        do {
            try fsm.updateConfig(config.stateConfig)
            let snap = try fsm.update(gap: Double(offset))
            bonded = snap.state == .bonded
            progress = CGFloat(snap.progress)
        } catch {
            // Slider ranges keep gBreak > gBond; ignore any transient out-of-range value.
        }
    }

    private func resetStage(animated: Bool) {
        dragStartOffset = nil
        dockGeneration += 1
        let generation = dockGeneration

        guard animated else {
            offset = 0
            bonded = true
            progress = 0
            if var next = try? BondStateMachine(config: config.stateConfig) {
                _ = try? next.update(gap: 0)
                fsm = next
            }
            return
        }

        if bonded {
            // Already bonded: `BondShape.animatableData` (`progress`) and `offset` spring together.
            withAnimation(releaseAnimation) {
                offset = 0
                progress = 0
            }
            _ = try? fsm.update(gap: 0)
        } else {
            // Detached reattachment: keep the target glass surface and glyph driven by the
            // same animated `offset`, and establish the merged bond only upon actual contact.
            withAnimation(releaseAnimation) {
                offset = 0
            } completion: {
                guard dockGeneration == generation, dragStartOffset == nil else { return }
                applyOffset(0)
            }
        }
    }

    private var readoutSection: some View {
        let dock = (try? BondMath.computeDockRadii(d: Double(offset), config: config.dockConfig))
            ?? DockRadii(rIn: 0, rOut: config.rOutMax)
        let overlap = (try? BondMath.computeContactOverlap(dpr: Double(max(1, displayScale)))) ?? 2
        let stateLabel: String = {
            if reduceMotion && bonded && offset > 0.5 { return BondState.detached.rawValue }
            return fsm.state.rawValue
        }()

        return VStack(alignment: .leading, spacing: NightFlight.grid(2)) {
            Text("Readout")
                .font(.headline)
                .foregroundStyle(NightFlight.ink)
            VStack(spacing: NightFlight.grid(1)) {
                readoutRow("State", stateLabel)
                readoutRow("Progress (p)", String(format: "%.3f", reduceMotion ? 0 : Double(progress)))
                readoutRow("Gap", String(format: "%.1f pt", Double(offset)))
                readoutRow("R_in / R_out", String(format: "%.1f / %.1f pt", dock.rIn, dock.rOut))
                readoutRow("Overlap", String(format: "%.2f pt (@%.0fx)", overlap, Double(displayScale)))
                readoutRow("Reduce Motion", reduceMotion ? "on" : "off")
            }
            .padding(NightFlight.grid(3))
            .nightFlightSurface(radius: NightFlight.radiusSmall)
        }
    }

    private func readoutRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.caption).foregroundStyle(NightFlight.muted)
            Spacer()
            Text(value).font(.caption.monospacedDigit()).foregroundStyle(NightFlight.ink)
        }
    }

    private var controlsSection: some View {
        VStack(alignment: .leading, spacing: NightFlight.grid(3)) {
            Text("Parameters")
                .font(.headline)
                .foregroundStyle(NightFlight.ink)

            sliderRow("D", value: $config.D, range: 12...72, step: 0.5, format: "%.1f pt")
            sliderRow("s", value: $config.s, range: 0.1...0.9, step: 0.02, format: "%.2f")
            sliderRow("R_in_max", value: $config.rInMax, range: 0...28, step: 0.5, format: "%.1f pt")
            sliderRow("R_out_max", value: $config.rOutMax, range: 0...28, step: 0.5, format: "%.1f pt")
            sliderRow("gBreak", value: $config.gBreak, range: 8...56, step: 0.5, format: "%.1f pt")

            Toggle("0.2× slow-motion release", isOn: $slowMotion)
                .foregroundStyle(NightFlight.ink)
            Toggle("Path outline overlay", isOn: $showOutline)
                .foregroundStyle(NightFlight.ink)

            HStack(spacing: NightFlight.grid(3)) {
                Button("Dock to source") { resetStage(animated: true) }
                    .buttonStyle(NightFlightPillButtonStyle(prominent: false))
                Button("Reset") {
                    config = .nightFlightCircle
                    slowMotion = false
                    showOutline = false
                    resetStage(animated: false)
                }
                .buttonStyle(NightFlightPillButtonStyle(prominent: false))
            }
        }
    }

    private func sliderRow(
        _ title: String,
        value: Binding<Double>,
        range: ClosedRange<Double>,
        step: Double,
        format: String
    ) -> some View {
        VStack(spacing: 4) {
            HStack {
                Text(title).font(.caption).foregroundStyle(NightFlight.muted)
                Spacer()
                Text(String(format: format, value.wrappedValue))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(NightFlight.ink)
            }
            Slider(value: value, in: range, step: step)
                .tint(NightFlight.accent)
        }
    }

    private var busyBackground: some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: 0x0D2B3E), Color(hex: 0x1A5E63), Color(hex: 0x4A2545), Color(hex: 0x8F4F24)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [Color(hex: 0x7CE0C3).opacity(0.65), .clear],
                center: .topLeading,
                startRadius: 10,
                endRadius: 180
            )
            RadialGradient(
                colors: [Color(hex: 0xE8B65C).opacity(0.65), .clear],
                center: .bottomTrailing,
                startRadius: 10,
                endRadius: 200
            )
            Canvas { context, size in
                var grid = Path()
                let step: CGFloat = 18
                var x: CGFloat = 0
                while x <= size.width {
                    grid.move(to: CGPoint(x: x, y: 0))
                    grid.addLine(to: CGPoint(x: x, y: size.height))
                    x += step
                }
                var y: CGFloat = 0
                while y <= size.height {
                    grid.move(to: CGPoint(x: 0, y: y))
                    grid.addLine(to: CGPoint(x: size.width, y: y))
                    y += step
                }
                context.stroke(grid, with: .color(.white.opacity(0.16)), lineWidth: 1)
            }
        }
        .allowsHitTesting(false)
    }
}
#endif
