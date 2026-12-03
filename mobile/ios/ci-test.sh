#!/usr/bin/env bash
set -euo pipefail
mkdir -p artifacts/ios
# Surface failing assertions on the check itself without downloading simulator videos.
report_failure() {
  local status=$?
  if (( status != 0 )); then
    for bundle in artifacts/ios/*.xcresult; do
      [[ -d "$bundle" ]] || continue
      if xcrun xcresulttool get test-results summary --path "$bundle" > "$bundle.summary.json"; then
        python3 - "$bundle.summary.json" <<'PY'
import json, sys
with open(sys.argv[1]) as handle:
    for failure in json.load(handle).get("testFailures", []):
        text = f"{failure.get('testName', '')} {failure.get('failureText', '')}".strip()
        if text:
            print("::error::" + text[:1400].replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A"))
PY
      fi
    done
  fi
  exit "$status"
}
trap report_failure EXIT
# Keep SDK module and stat caches local to each runner. A restored build can
# contain explicit modules under Build on newer Xcode toolchains.
derived_data="${IOS_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/StartripsCI}"
source_packages="${IOS_SOURCE_PACKAGES:-$derived_data/SourcePackages}"
if [[ -d "$derived_data/Build" ]]; then
  find "$derived_data/Build" -type d -name '*ExplicitPrecompiledModules' -prune -exec rm -rf {} +
fi

# A different scope may have left a previous test plan in restored products.
rm -f "$derived_data"/Build/Products/*.xctestrun

device=$(xcrun simctl list devices available --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next(x["udid"] for k,v in d["devices"].items() if "iOS" in k for x in v if x["name"].startswith("iPhone")))')
xcrun simctl bootstatus "$device" -b &
boot_pid=$!
destination="platform=iOS Simulator,id=$device"
xcode_args=(
  -workspace mobile/ios/Startrips.xcworkspace -scheme Startrips -testPlan StartripsCI
  -destination "$destination"
  -derivedDataPath "$derived_data" -clonedSourcePackagesDirPath "$source_packages"
  CODE_SIGNING_ALLOWED=NO
)
unit_targets=(-only-testing:StartripsMediaTests -only-testing:StartripsTests)
test_targets=("${unit_targets[@]}")
if [[ "${IOS_RUN_UI_TESTS:-true}" == true ]]; then
  test_targets+=(-only-testing:StartripsUITests)
fi
xcodebuild build-for-testing "${xcode_args[@]}" "${test_targets[@]}"
wait "$boot_pid"

runs=("$derived_data"/Build/Products/*.xctestrun)
if [[ "${#runs[@]}" != 1 || ! -f "${runs[0]}" ]]; then
  echo "Expected one Xcode test manifest under $derived_data/Build/Products" >&2
  exit 1
fi
python3 - "${runs[0]}" "${test_targets[@]}" <<'PYTHON'
import plistlib
import sys

with open(sys.argv[1], "rb") as manifest:
    config = plistlib.load(manifest)
targets = {
    target["BlueprintName"]
    for variant in config["TestConfigurations"] if variant.get("IsEnabled", True)
    for target in variant["TestTargets"]
}
missing = {arg.split(":", 1)[1] for arg in sys.argv[2:]} - targets
if missing:
    sys.exit("Xcode did not select required test targets: " + ", ".join(sorted(missing)))
PYTHON

test_args=(-xctestrun "${runs[0]}" -destination "$destination")
test_limits=(
  -test-timeouts-enabled YES -maximum-test-execution-time-allowance 180
  -retry-tests-on-failure -test-iterations 2 -test-repetition-relaunch-enabled YES
)
xcodebuild test-without-building "${test_args[@]}" "${unit_targets[@]}" "${test_limits[@]}" \
  -parallel-testing-enabled NO -resultBundlePath artifacts/ios/StartripsUnitTests.xcresult

if [[ "${IOS_RUN_UI_TESTS:-true}" == true ]]; then
  # Each worker gets its own simulator, app data, and device orientation.
  xcodebuild test-without-building "${test_args[@]}" -only-testing:StartripsUITests "${test_limits[@]}" \
    -parallel-testing-enabled YES -parallel-testing-worker-count 2 \
    -resultBundlePath artifacts/ios/StartripsUITests.xcresult
fi
