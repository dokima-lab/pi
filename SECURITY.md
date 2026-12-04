# Security

This is [Dokima](https://github.com/dokima-lab/dokima)'s fork of pi. Report security problems in it to
Dokima, not to pi's developers.

Dokima's job includes keeping raw lab data from being changed and results from being mislabelled, so these
count as security problems: sandbox escapes, ways to write to raw files, plugin code running outside the
sandbox, a plugin getting a *Verified* badge it shouldn't have, and file contents being sent anywhere other
than the model the user chose. In this fork that includes any way to make `dokima` write, edit or run a
command through the model while its tools are read-only, and any request it sends to pi's servers.

Please report them privately through GitHub: **Security → Report a vulnerability** on this repository. If
that button is missing, report it on Dokima's main repository instead:
https://github.com/dokima-lab/dokima/security/advisories/new

Don't open a public issue. There is no software release yet, so there are no supported versions.

Problems that exist in pi itself (not caused by this fork) can also be reported to pi as described in its
own security policy: https://github.com/earendil-works/pi/blob/main/SECURITY.md
