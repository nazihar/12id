#!/usr/bin/env python3
"""Writes or checks the list of everything an app can use from the SDK.

    api/public-api.py check  <target triple> <sdk path, or - for none> <folder>...
    api/public-api.py update <target triple> <sdk path, or - for none> <folder>...

On a Mac one folder is enough: DerivedData/Build/Products/Debug-iphonesimulator, with the target arm64-apple-ios15.0-simulator.
Make the list on a Mac: the compiler on Linux leaves out some annotations. `check` fails when the SDK differs from OneTwoIdSDK.api; `update` rewrites
that file, so a change of the public functions always shows in the review.
"""
import difflib
import json
import pathlib
import subprocess
import sys
import tempfile

MODULE = "OneTwoIdSDK"
LIST = pathlib.Path(__file__).with_name(f"{MODULE}.api")

# Every type has these; compilers differ in whether they say so.
IMPLICIT = {"Copyable", "Escapable", "BitwiseCopyable", "SendableMetatype"}


def symbol_graph(target, sdk, folders):
    tool = ["xcrun", "swift-symbolgraph-extract"] if sys.platform == "darwin" else ["swift-symbolgraph-extract"]
    with tempfile.TemporaryDirectory() as output:
        command = tool + [
            "-module-name", MODULE, "-target", target,
            "-minimum-access-level", "public", "-skip-synthesized-members", "-output-dir", output]
        for folder in folders:
            command += ["-I", folder, "-F", folder]
        if sdk != "-":
            command += ["-sdk", sdk]
        subprocess.run(command, check=True)
        # A second file per module that the SDK extends; it is part of the public functions too.
        return [json.loads(path.read_text()) for path in sorted(pathlib.Path(output).glob("*.symbols.json"))]


def declarations(graphs):
    names, lines = {}, []
    for graph in graphs:
        names.update({symbol["identifier"]["precise"]: ".".join(symbol["pathComponents"]) for symbol in graph["symbols"]})
    conformances = {}
    for graph in graphs:
        for relation in graph["relationships"]:
            if relation["kind"] in ("conformsTo", "inheritsFrom") and relation["source"] in names:
                target = names.get(relation["target"]) or relation.get("targetFallback", relation["target"])
                target = target.split(".")[-1]
                if target not in IMPLICIT:
                    conformances.setdefault(relation["source"], set()).add(target)
        for symbol in graph["symbols"]:
            text = "".join(part["spelling"] for part in symbol["declarationFragments"])
            lines.append(f"{'.'.join(symbol['pathComponents'])}: {' '.join(text.split())}")
    for source, targets in conformances.items():
        lines.append(f"{names[source]}: conforms to {', '.join(sorted(targets))}")
    return sorted(set(lines))


def main():
    if len(sys.argv) < 5 or sys.argv[1] not in ("check", "update"):
        sys.exit(__doc__)
    found = declarations(symbol_graph(sys.argv[2], sys.argv[3], sys.argv[4:]))
    if not found:
        sys.exit(f"{MODULE} has no public declarations: is this the right folder?")
    if sys.argv[1] == "update":
        LIST.write_text("\n".join(found) + "\n")
        print(f"{len(found)} declarations written to {LIST}")
        return
    changes = list(difflib.unified_diff(LIST.read_text().splitlines(), found, "checked in", "this build", lineterm="", n=0))
    if changes:
        print("\n".join(changes))
        sys.exit(f"The public functions changed. If that is intended, run `{sys.argv[0]} update` and commit the file.")
    print(f"{len(found)} declarations, unchanged")


if __name__ == "__main__":
    main()
