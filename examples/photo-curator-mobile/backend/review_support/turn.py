"""One private stdio App Server turn. Launched with python -I and an empty home."""
import json
import os
import sys

from openai_codex import ApprovalMode, Codex, CodexConfig, ImageInput, Sandbox, TextInput, __version__


def turn(job, *, after_turn=None):
    if __version__ != "0.177.4":
        raise RuntimeError("Check the pinned SDK")
    # The gate accepts one request with this per-process capability. Neither
    # the SDK nor App Server receives the server's OpenAI key.
    overrides = (
        'model_provider="curator"',
        f'model_reasoning_effort="{job["effort"]}"',
        'model_providers.curator.name="OpenAI via local review gate"',
        f'model_providers.curator.base_url="http://127.0.0.1:{job["port"]}/v1"',
        'model_providers.curator.wire_api="responses"',
        'model_providers.curator.requires_openai_auth=true',
        'model_providers.curator.request_max_retries=0',
        'model_providers.curator.stream_max_retries=0',
        'model_providers.curator.stream_idle_timeout_ms=60000',
        'cli_auth_credentials_store="ephemeral"',
        'history.persistence="none"',
        'analytics.enabled=false',
        'feedback.enabled=false',
        'otel.exporter="none"',
        'otel.trace_exporter="none"',
        'otel.metrics_exporter="none"',
        'check_for_update_on_startup=false',
        'web_search="disabled"',
        'project_doc_max_bytes=0',
        'features.api_key_model_discovery=false',
        'features.api_key_cyber_access_programs=false',
        'features.shell_tool=false',
        'features.shell_snapshot=false',
        'features.unified_exec=false',
        'features.view_image=false',
        'features.apps=false',
        'features.hooks=false',
        'features.plugins=false',
        'features.image_generation=false',
        'features.multi_agent=false',
        'features.enable_request_compression=false',
        'features.skip_host_skill_discovery=true',
        'features.unbounded_connection_retries=false',
    )
    config = CodexConfig(cwd=os.getcwd(), config_overrides=overrides)
    with Codex(config) as client:
        client.login_api_key(job["capability"])
        if client.account().account.root.type != "apiKey":
            raise RuntimeError("Expected API-key auth")
        thread = client.thread_start(
            model=job["model"], model_provider="curator", ephemeral=True,
            base_instructions=job["instructions"], sandbox=Sandbox.read_only,
            approval_mode=ApprovalMode.deny_all,
        )
        content = [TextInput(job["text"]), *(ImageInput(url) for url in job["images"])]
        result = thread.run(content, output_schema=job["schema"])
        if result.status.value != "completed" or not result.final_response or not result.usage:
            raise RuntimeError("Incomplete review")
        if after_turn is not None:
            after_turn(thread, result.final_response)
        usage = result.usage.total
        return result.final_response, usage.input_tokens, usage.cached_input_tokens, usage.output_tokens


if __name__ == "__main__":
    json.dump(turn(json.load(sys.stdin)), sys.stdout)
