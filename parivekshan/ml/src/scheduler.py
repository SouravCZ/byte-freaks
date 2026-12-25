"""Opt-in scheduler wrapper for the gated retrain pipeline.

This module NEVER replaces the active model on its own. It requires both the
explicit --enabled flag and ENABLE_SCHEDULER=true plus ENABLE_RETRAIN=true in the
environment; otherwise it exits immediately. All retrain attempts still go through
retrain_pipeline.run_pipeline() and its promotion thresholds and audit log.

Usage:
    ENABLE_SCHEDULER=true ENABLE_RETRAIN=true python scheduler.py --enabled --interval 24
"""

import argparse
import os
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)


def run_once():
    from retrain_pipeline import run_pipeline
    return run_pipeline()


def main():
    parser = argparse.ArgumentParser(description='Opt-in gated retrain scheduler')
    parser.add_argument('--interval', type=float, default=24.0, help='Hours between attempts')
    parser.add_argument('--enabled', action='store_true', help='Explicit opt-in flag')
    parser.add_argument('--once', action='store_true', help='Run one attempt and exit')
    args = parser.parse_args()

    if (
        not args.enabled
        or os.getenv('ENABLE_SCHEDULER') != 'true'
        or os.getenv('ENABLE_RETRAIN') != 'true'
    ):
        print(
            'Scheduler disabled. Retraining never runs on a timer by default. '
            'To opt in, pass --enabled and set ENABLE_SCHEDULER=true and ENABLE_RETRAIN=true.'
        )
        return 1

    run_once()
    if args.once:
        return 0

    while True:
        time.sleep(args.interval * 3600)
        run_once()


if __name__ == '__main__':
    sys.exit(main())
