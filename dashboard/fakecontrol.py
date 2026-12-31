"""Test helper, not shipped: a dashboard that a control plugin manages (contract v10), with its sign-in."""

import contextlib


class Outside:
    def accepts(self, _session):
        return True

    def login_url(self):
        return "https://panel.example/in"

    def login_name(self):
        return "Panel"

    def logout_url(self):
        return "https://panel.example/out"


@contextlib.contextmanager
def managed(server, control=None):
    """Sessions made with server.sign_session() count as signed in from outside."""
    keep, control = (server.PLUGINS.control, server.CONTROL), control or Outside()
    server.PLUGINS.control, server.CONTROL = control, server.control_with(control)
    try:
        yield server.CONTROL
    finally:
        server.PLUGINS.control, server.CONTROL = keep
