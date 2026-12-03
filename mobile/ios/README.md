# Startrips iPhone — #767

[中文开发与验收指南](README.zh-CN.md)

The `Startrips` shared scheme has an ordinary SwiftUI application entry, a hosted
XCTest/Swift Testing target and an XCUITest target. Requires Xcode 16+ and iOS 17+.
Install the repository's pinned pnpm dependencies before opening
`Startrips.xcodeproj`. The application's normal build phase invokes
`bundle-scene.sh`; CI uses that same build path. Select a signing team for a real
iPhone. No signing identity or deployment credential is committed.

The installed app connects directly to the first-party HTTPS deployment at
`https://106.53.130.142`; ordinary users never configure a server.
Only an explicit DEBUG launch with `-allow-server-override` shows a developer
test-origin field. The dark welcome screen offers only 登录 and 粘贴分享链接:
sign-in is native (email/password against `/api/auth/sign-in/email`, or Google
through `ASWebAuthenticationSession` and `/api/native-auth`). The returned
host-only Secure session cookies go into a fresh owner profile; with no active
Organization the app lists them, activates the only one, or shows a native
picker. An account without an Organization gets a native Atlas-name step that
runs the web gate's create → set-active → bootstrap calls; an Organization
without an Atlas (also found on a later launch) gets the same step, prefilled,
for bootstrap only. Registration and password reset open the web page in Safari View
Controller. There is no in-app web sign-in page. A later launch reopens the Atlas directly while the persistent owner
profile still holds a session; a missing or expired session returns to the
welcome screen instead of showing an error.
Guest entry reads a copied `/share#<token>` link from the pasteboard. Tokens
remain in native session memory; guest requests carry only the bearer header
and never owner cookies. The Atlas header's account button opens a native menu
(switch Atlas, paste a share link, sign out); switching access modes clears
native navigation and the local scene, and sign-out also removes the profile's
cookies. The shell is dark and full-bleed: the scene draws under the status bar
and home indicator and pads itself with `env(safe-area-inset-*)`.

## Scene and navigation

The native Atlas follows the **Night Flight** concept: the globe is the stage
and the bundled scene renders only the globe. SwiftUI owns every control: the
wordmark and a Settings avatar (account actions, map label language 中文/双语,
city names), a draggable year/month time ribbon (dragging previews the camera
across Journeys by date; a finer track places the focused Journey's Route Points
by `occurredAt`, evenly by order when undated; release commits), and a three-detent Journey
card (peek: title, dates, route stats, horizontal swipe switches Journey;
medium: the real cover, loaded natively through the same scoped read path as
native Story, plus Route Points; large: the note and every Journey). Signed
media URLs never reach the scene. On iOS 18 Story zooms out of the cover; system
pops leave Story through its own exit. Tokens live in `Sources/Design/`.
Low vision follows Dynamic Type, Bold Text and Increase Contrast only; globe
labels are fewer, at least 15pt, opaque and haloed (`Scene/scene.css`); the
detail map's MapLibre labels get the same floor through `Scene/detailMap.ts`,
which patches the iPhone bundle's MapLibre prototype only.

`Sources/App/AppRouter.swift` owns the navigation stack, selection and revision.
`Scene/main.tsx` bundles the real production `LivingAtlasGlobe` (Three.js and
MapLibre), `JourneyTimeline`, `public/earth`, production fonts, brand resources,
and the MapLibre worker. It does not import login, preview or private media
components. The server projects only the Journey/Route Point/media identity
needed for presentation; no Home Base or Everyday Fragment is included.

The read-only loopback server binds **127.0.0.1**, serves bundled resources, and
proxies only the existing public `/api/mapstyle` and sprite endpoints. It has no
session cookies or owner API. The local WKWebView uses a nonpersistent data store;
owner requests use ephemeral URLSessions with explicit cookies. Origin and main-frame checks
guard native messages. External navigation and redirects are refused.

Contract version 2 (snapshots, events, native commands) uses `scopeId`, `revision`, `requestId`, `journeyId`,
`routePointId`, `assetId`; `StoryHandoff.revision` is the Journey's server revision.
Snapshot revision changes on data refresh/process recovery, not every point tap,
so rapid consecutive selections from one snapshot are accepted in WK message
order. Duplicate IDs, stale scopes/revisions and foreign point/media ownership
are rejected. Render acknowledgements also bind the current selection request.
Swift and TypeScript decode the same synthetic `Fixtures/bridge.json`.
Native -> scene commands (`focus`, `timeWindow`, `chrome` globe-only, `insets`, `labels`)
carry the live scope and revision without bumping it; stale or foreign commands
are dropped by `decodeCommand` and refused by `validateSceneCommand`.

The native time ribbon sends a time window and a preview focus while dragging; only the released Journey is committed as the selection. The card reports its settled height as camera insets so the globe stays above it.

Manual camera input suspends commanded centering until the next selection. After about 20 seconds of inactivity, the production renderer releases to idle rotation at the current orientation. Detail-map input uses
the production controller. Card connector lines are hidden. Account Earth
preference is fetched through the existing account endpoint; guest mode does not
query account preferences. Native foreground/periodic refresh revalidates access.
Navigation reconstruction re-resolves saved IDs against freshly authorized data;
guest navigation and credentials are never saved. WK content process recovery
rebuilds the scene from the native snapshot, with two bounded automatic retries.

## Journey composer (owner only)

`Sources/App/JourneyComposerView.swift` creates and edits a Journey and its
Route Points in a native sheet: from the empty Atlas, the top bar's plus, or
the card's pencil. Place search and reverse lookup use `/api/locations`; a
MapKit map places a point by its centre. `Sources/App/JourneyComposer.swift`
builds the `POST /api/journeys` / `PATCH /api/journeys/:id` body with the web
composer's validation: edits echo `revision`, point ids, `occurredAt` and the
light effect, and omit per-point extras so the server keeps them. A stale save
(409 `JOURNEY_ROUTE_CHANGED`) is never retried: the member reloads the newer
Journey or merges their edits into it and saves again. Delete offers an undo
through `POST /api/journeys/:id/restore`. A saved Journey reaches the globe at
once through a new scene revision, then the normal refresh installs the
server's Atlas. Shares never show these entries.

## Share links (owner only)

`Sources/App/JourneyShareView.swift` opens from the card's share button. The
owner picks the web dialog's expiry (1, 7 or 30 days, or a custom instant within
a year), optionally scopes the link to chosen media, and creates it with
`POST /api/shares`; the link (`<origin>/share#<token>`) goes straight to the
system share sheet. The raw token lives only in that sheet's view state and is
never logged, persisted or listed. The sheet lists this Journey's active links
from `GET /api/shares` and revokes one through `POST /api/shares/:id/revoke`
after a confirmation. `Sources/App/JourneyShare.swift` holds the request,
response and store code; every call goes through `AtlasSession.api`.

## Native Story and playback

The application links the local StartripsMedia package. StoryDestination constructs the viewer using the current AtlasSession and AppRouter selection. See [Native media integration](NativeMedia/INTEGRATION.md) for the owner/guest contract, background transfers and native test targets.

The 立体之书 style bundles the web Three.js book as a separate local WebKit
document. Its scoped bridge receives resized pictures from native Story, and
the original video plays through the native player. The settled book position
returns through the same Story cursor and Atlas navigation as the other styles.

## CI selection

All rules use the entire PR merge-base diff, including both sides of renames.
Main push uses before..after; missing identities and manual exact-main recovery
fail closed to full coverage. The stable required `ci / verify` independently
reclassifies scope and rejects failures, cancellations, missing results and
unexpected work in lanes declared skipped.

| Change | Native | Web |
| --- | --- | --- |
| iOS-only source/design | Swift/TS bridge checks, application build, XCTest/Swift Testing, one simulator XCUITest | No browser, core or keepsake runner |
| Documentation only | No macOS runner | No product runners |
| iOS + mapped `JourneyTimeline` component | Native suite | Core, keepsake, shell-composer shard |
| Other shared runtime, unknown paths or CI rules | Native unit suites when native inputs are affected. XCUITest for native product changes or unknown diffs. | Full eight shards, core, keepsake |
| Ordinary Web changes | Native only for shared inputs | Original full Web matrix |
| Legal ledger-only final | Skip only with exact Source evidence | Existing Source proof contract preserved |

The selected matrix is computed before runner allocation. Main pushes use the
same scope rules, and newer PR heads cancel older CI runs. Native CI builds the
Startrips scheme once, including both the app and Swift package test targets.
Unit tests run serially. XCUITest uses two isolated simulator workers when the
diff changes iOS product files. Missing diff information runs the full suite.

The hosted cache stores Xcode build outputs and SwiftPM sources keyed by the
toolchain and project inputs. Xcode's SDK module and stat caches stay local
to each runner. The `.xcresult` bundles retain the test diagnostics and
screenshots.

The deterministic scope tests cover native/docs/mixed/unknown paths, earlier PR
commits, renames, push ranges, missing SHAs, runner gates, Source reuse and
failure/cancellation propagation. Existing exact-main, ledger and all 44 browser
command assertions remain in CI. No heavy local tests/builds were run.

## Build and verify the integrated app

From the repository root on macOS, install the pinned pnpm dependencies with
`pnpm install --frozen-lockfile`. Open `mobile/ios/Startrips.xcworkspace`,
select the shared `Startrips` scheme and an iPhone, then Run. The build phase
bundles the same Atlas scene used by the app. For owner upload recovery, deploy
the server change in #769 before distributing the iPhone build. It adds the
authenticated `GET /api/uploads/{id}/status` endpoint used after interruptions.

1. Run `bash mobile/ios/ci-test.sh` from the repository root on an Apple runner.
   Both unit test targets use the same simulator. Results are written under
   `artifacts/ios/`.
2. The UI tests enter the bundled Atlas and the normal Story destination. They
   exercise point selection, the time slider, interrupted and completed paging,
   Journey Playback and return to Atlas. Photo fixtures use a test-only session
   and private navigation defaults for each launch.
3. On a real iPhone, use an authorized owner Atlas: globe → consecutive Route
   Points → real Story → Back; verify the same selected point. Drag both globe
   and detail map, wait about 20 seconds, check centering and hidden connectors.
   Repeat with a guest share, background/foreground, revoked access, content
   invalidation and WK process recovery. Capture device/OS/head and screenshots.
   **No real iPhone is attached to this session; none of this is claimed passed.**
4. Independent Source review and exact Source CI precede the one ledger-only
   seal. This implementation creates no review receipt or ledger, and does not
   merge, deploy, change ONE, clear STOP or touch other owners' worktrees.
