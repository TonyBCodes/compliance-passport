# Dockerfile — the Docredi virus scanner server.
#
# WHAT THIS BUILDS
#   One small server that does exactly one job: scan uploaded files for
#   viruses before the web app stores them. Inside it run three programs:
#     - clamd      ClamAV's scanner. Listens ONLY on 127.0.0.1:3310, so
#                  nothing outside this server can talk to it directly.
#     - freshclam  ClamAV's updater. Downloads new virus signatures daily.
#     - stunnel    The locked front door, on port 3311. It accepts only
#                  TLS 1.3 connections that show a client certificate signed
#                  by Docredi's private certificate authority, then passes
#                  the conversation through to clamd.
#   See README.md in this folder for why, and how to set it up.
#
# WHY THE OFFICIAL IMAGE
#   clamav/clamav is published by Cisco Talos, ClamAV's maintainers. The
#   "1.5" tag follows the 1.5 release line (bug and security fixes) and
#   already contains a full set of virus signatures, so the scanner is
#   ready within about a minute of starting. It is Alpine Linux based.
FROM clamav/clamav:1.5

# stunnel: the TLS front door. Upgrade everything else while we are here
# so security fixes in the base system are picked up on every build.
RUN apk update && apk upgrade && apk add --no-cache stunnel \
    && rm -rf /var/cache/apk/*

# clamd settings we change from the image's defaults. Settings appended at
# the end of clamd.conf; the image leaves TCPAddr commented out (which
# would mean "listen on every network"), so ours becomes the only one.
#   TCPAddr 127.0.0.1    only this server can reach clamd (stunnel can)
#   StreamMaxLength 12M  the app refuses files over 10 MB, so 12 MB is
#                        enough; anything bigger is refused by clamd too
#   MaxThreads 4         a few scans at once is plenty for a small server
RUN printf '\n# --- Docredi settings (see scanner/Dockerfile) ---\nTCPAddr 127.0.0.1\nStreamMaxLength 12M\nMaxThreads 4\n' \
    >> /etc/clamav/clamd.conf

COPY stunnel.conf /etc/stunnel/docredi.conf
COPY start-scanner.sh /usr/local/bin/start-scanner.sh
RUN chmod 755 /usr/local/bin/start-scanner.sh

# Only the locked front door is offered to the outside.
EXPOSE 3311

# tini is a tiny "first process" that passes on stop signals and cleans up
# finished child programs. The image already includes it.
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/start-scanner.sh"]
