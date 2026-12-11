import argparse
from pathlib import Path
import sys

from projection import project
from report import print_summary, write_report
from sheets import InputError, read_network, read_scenario


ROOT = Path(__file__).resolve().parent


def arguments(argv=None):
    parser = argparse.ArgumentParser(
        description="Check warehouse stock over a supplier shutdown."
    )
    parser.add_argument("scenario", type=Path, nargs="?", default=ROOT / "data/scenario.json")
    parser.add_argument("--data", type=Path, default=ROOT / "data", help="Folder of input sheets")
    parser.add_argument("--output", type=Path, default=ROOT / "out/report.html")
    return parser.parse_args(argv)


def main(argv=None):
    args = arguments(argv)
    try:
        network = read_network(args.data)
        scenario = read_scenario(args.scenario, network)
        result = project(network, scenario)
        write_report(args.output, network, scenario, result)
    except (OSError, UnicodeError, InputError) as exc:
        print(f"Cannot run: {exc}", file=sys.stderr)
        return 2

    print_summary(network, scenario, result)
    print(f"Report: {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
