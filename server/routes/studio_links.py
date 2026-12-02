"""Widget Studio links from other apps (`services/studio_links.py`).

Only the back-link check lives here; whether links are honoured at all is the
`studio_links` capability, which the browser reads from `/api/capabilities`.
It answers yes or no about a host on an admin's list, so it needs a signed-in
caller but not who they are.
"""

from fastapi import APIRouter, Depends

from middleware.auth import require_auth
from services import studio_links

router = APIRouter()


@router.get("/back")
def check_back_link(url: str = "", _token: str = Depends(require_auth)):
    """Whether the studio may offer `url` as the way back to the app that sent the link."""
    return {"allowed": studio_links.enabled() and studio_links.back_link_allowed(url)}
