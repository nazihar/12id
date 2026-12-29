#!/usr/bin/env python3
"""Signs in to a mail server as the console does, and sends nothing (init.sh check).

  <the SMTP_URL on stdin> | smtp-login.py [CA file]

Prints one line without the password. Exit status 1: the console could not send mail with this URL."""
import smtplib
import ssl
import sys
import urllib.parse

url = urllib.parse.urlsplit(sys.stdin.read().strip())
ca = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None
try:
    port = url.port or (465 if url.scheme == 'smtps' else 587)
    if url.scheme not in ('smtp', 'smtps') or not url.hostname:
        raise ValueError
except ValueError:
    sys.exit('SMTP_URL is not like smtp://user:password@host:587; write @ as %40 inside the user name and the password')
where = f'{url.hostname}:{port}'
context = ssl.create_default_context()
if ca:
    context.load_verify_locations(ca)
try:
    if url.scheme == 'smtps':
        server = smtplib.SMTP_SSL(url.hostname, port, timeout=10, context=context)
    else:
        server = smtplib.SMTP(url.hostname, port, timeout=10)
        server.ehlo()
        if server.has_extn('starttls'):
            server.starttls(context=context)
    with server:
        if not url.username:
            server.noop()
            print(f'{where} answers (no sign-in)')
        else:
            user = urllib.parse.unquote(url.username)
            server.login(user, urllib.parse.unquote(url.password or ''))
            print(f'{where} accepts {user}')
except smtplib.SMTPAuthenticationError as error:
    sys.exit(f'{where} refuses the user name or password ({error.smtp_code})')
except smtplib.SMTPNotSupportedError:
    sys.exit(f'{where} offers no password sign-in')
except ssl.SSLError as error:
    sys.exit(f'{where}: {error.reason or error} (wrong port for the kind of URL, or a certificate this host does not trust)')
except (OSError, smtplib.SMTPException) as error:
    sys.exit(f'{where} does not answer: {error}')
