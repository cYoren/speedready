#!/bin/sh
# Launcher installed as /usr/bin/speedready by the .deb.
PYTHONPATH=/usr/lib/speedready:/usr/lib/speedready/vendor
export PYTHONPATH
exec /usr/bin/python3 /usr/lib/speedready/speedready.py "$@"
