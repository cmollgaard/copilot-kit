import json


class JsonLoaderFactoryAdapter:
    def load_payload(self, raw: str):
        return json.loads(raw)
