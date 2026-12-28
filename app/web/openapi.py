"""Print the API schema, which the frontend turns into TypeScript types."""
import json

from pydantic import TypeAdapter

from app.web.discord_api import DiscordApi
from app.web.main import create_app
from app.web.schemas import ClientMsg, ServerMsg


def build_schema() -> dict:
    app = create_app("", DiscordApi("", "", ""), "", "", frontend_dir=None)
    schema = app.openapi()
    # WebSocket messages aren't part of OpenAPI, so add them by hand.
    for name, message, mode in (
        ("ServerMsg", ServerMsg, "serialization"), ("ClientMsg", ClientMsg, "validation")
    ):
        extra = TypeAdapter(message).json_schema(
            mode=mode, ref_template="#/components/schemas/{model}"
        )
        definitions = extra.pop("$defs", {})
        schema["components"]["schemas"].update(definitions)
        schema["components"]["schemas"][name] = extra
    return schema


if __name__ == "__main__":
    print(json.dumps(build_schema(), indent=2))
