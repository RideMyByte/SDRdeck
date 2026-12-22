# Security

Please report vulnerabilities privately through the "Report a vulnerability" function of the repository, not in a public issue.

Notes for operators: the hub needs a login, but use HTTPS when it is reachable from the internet. The edge port is authenticated and unencrypted; keep it inside your network or a VPN. Radio content is untrusted input: it is treated as text everywhere and decoders run as separate processes without extra privileges.
