# -*- coding: utf-8 -*-
#
# Shared write-token resolution for the acre-side TSS tools.
# Order: --token-file, then ~/.config/tss/token, then $TSS_TOKEN. There is no --token
# option: a token on the command line is visible to every user in `ps` (SCOPE-SECURITY P6).

import os

TOKEN_FILE_DEFAULT = os.path.expanduser("~/.config/tss/token")


def resolve(token_file=None):
    for path in (token_file, TOKEN_FILE_DEFAULT):
        if path and os.path.exists(path):
            with open(path) as fh:
                t = fh.read().strip()
            if t:
                return t
    return os.environ.get("TSS_TOKEN")
