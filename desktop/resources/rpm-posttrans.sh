#!/bin/sh
# rpm only. In an update the old package's removal script runs after the new one's install script and takes the
# `opendoc-desktop` link away again; this one runs last. fpm fills in none of electron-builder's names, so the paths are written out.
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --install /usr/bin/opendoc-desktop opendoc-desktop /opt/opendoc-desktop/opendoc-desktop 100 || ln -sf /opt/opendoc-desktop/opendoc-desktop /usr/bin/opendoc-desktop
else
    ln -sf /opt/opendoc-desktop/opendoc-desktop /usr/bin/opendoc-desktop
fi
