<!-- Who runs the coach: Claude Code, an Anthropic or OpenAI key, or another address. -->
<script lang="ts">
  import type { CoachProvider, SecretName } from "../data-format";
  import SecretInput from "./SecretInput.svelte";
  import {
    settings,
    testCoach,
    type CoachTest,
    updateSettings,
  } from "./settings-data.svelte";

  type KeyedProvider = Exclude<CoachProvider, "claude-code">;

  const OPTIONS: { value: CoachProvider; label: string }[] = [
    { value: "claude-code", label: "Claude Code, logged in on this computer" },
    { value: "anthropic", label: "Anthropic API key" },
    { value: "openai", label: "OpenAI API key" },
    {
      value: "compatible",
      label: "Other address (Ollama, LM Studio, OpenRouter, ...)",
    },
  ];
  const WHERE: Record<CoachProvider, string> = {
    "claude-code": "Claude Code sends it to Anthropic.",
    anthropic: "Anthropic gets it.",
    openai: "OpenAI gets it.",
    compatible:
      "Whatever runs at that address gets it, which may be this computer.",
  };
  const SECRETS: Record<KeyedProvider, SecretName> = {
    anthropic: "coach.anthropic.apiKey",
    openai: "coach.openai.apiKey",
    compatible: "coach.compatible.apiKey",
  };

  const coach = $derived(settings.view!.coach);

  let provider = $state(settings.view!.coach.provider);
  let address = $state(settings.view!.coach.compatible.address ?? "");
  let models = $state({
    anthropic: settings.view!.coach.anthropic.model ?? "",
    openai: settings.view!.coach.openai.model ?? "",
    compatible: settings.view!.coach.compatible.model ?? "",
  });
  let keys = $state({ anthropic: "", openai: "", compatible: "" });
  let busy = $state(false);
  let error = $state("");
  let testing = $state(false);
  let result = $state<CoachTest | null>(null);

  const keyed = $derived(provider === "claude-code" ? null : provider);
  const key = $derived(keyed ? coach[keyed].apiKey : null);
  const defaultModel = $derived(
    provider === "anthropic" || provider === "openai"
      ? coach[provider].defaultModel
      : "",
  );
  const dirty = $derived(
    provider !== coach.provider ||
      (keyed !== null &&
        (keys[keyed].trim() !== "" ||
          models[keyed].trim() !== (coach[keyed].model ?? ""))) ||
      (provider === "compatible" &&
        address.trim() !== (coach.compatible.address ?? "")),
  );
  const needsKey = $derived(
    (provider === "anthropic" || provider === "openai") &&
      !key?.set &&
      !keys[provider].trim(),
  );
  const complete = $derived(
    !needsKey &&
      (provider !== "compatible" ||
        (!!address.trim() && !!models.compatible.trim())),
  );

  function payload() {
    if (!keyed) return { provider };
    const fields = { apiKey: keys[keyed].trim(), model: models[keyed].trim() };
    return {
      provider,
      [keyed]:
        keyed === "compatible"
          ? { ...fields, address: address.trim() }
          : fields,
    };
  }

  function resetForm() {
    const c = settings.view!.coach;
    provider = c.provider;
    if (provider === "claude-code") return;
    models[provider] = c[provider].model ?? "";
    keys[provider] = "";
    if (provider === "compatible") address = c.compatible.address ?? "";
  }

  async function change(
    update: Parameters<typeof updateSettings>[0],
    saved = false,
  ) {
    busy = true;
    error = "";
    result = null;
    try {
      await updateSettings(update);
      if (saved) resetForm();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function test() {
    testing = true;
    result = null;
    result = await testCoach();
    testing = false;
  }
</script>

<div class="card">
  <div class="card-h"><h2>Coach</h2></div>
  <div class="card-b">
    <form
      onsubmit={(e) => {
        e.preventDefault();
        void change({ coach: payload() }, true);
      }}
    >
      <div class="field">
        <span class="label" id="coach-who">Who runs it</span>
        <div class="options" role="radiogroup" aria-labelledby="coach-who">
          {#each OPTIONS as option (option.value)}
            <label class="option">
              <input
                type="radio"
                name="coach-provider"
                value={option.value}
                bind:group={provider}
                disabled={busy}
              />
              {option.label}
              {#if option.value === "claude-code"}
                <span class="state">
                  {coach.claudeCode.found
                    ? "found"
                    : "not found on this computer"}
                </span>
              {/if}
            </label>
          {/each}
        </div>
      </div>
      {#if provider === "compatible"}
        <label class="field">
          <span class="label">Address</span>
          <input
            type="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="http://localhost:11434/v1"
            bind:value={address}
            disabled={busy}
          />
        </label>
      {/if}
      {#if keyed && key}
        <div class="field">
          <span class="label">Key</span>
          <div class="buttons">
            <SecretInput
              label="Coach key"
              placeholder={key.set
                ? `••••${key.last4}`
                : keyed === "compatible"
                  ? "Optional"
                  : "Paste your key"}
              bind:value={keys[keyed]}
              disabled={busy}
            />
            {#if key.set}
              <button
                class="icon-btn"
                type="button"
                disabled={busy}
                onclick={() => change({ remove: [SECRETS[keyed]] })}
                >Remove</button
              >
            {/if}
          </div>
        </div>
        <label class="field">
          <span class="label">Model</span>
          <input
            type="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder={defaultModel || "Required"}
            bind:value={models[keyed]}
            disabled={busy}
          />
        </label>
      {/if}
      {#if provider === "compatible"}
        <p class="muted">
          A small context cuts the prompt without an error. For Ollama set
          OLLAMA_CONTEXT_LENGTH to at least 32768. For LM Studio load the model
          with a context length of at least 32k.
        </p>
      {/if}
      <div class="buttons actions">
        <button
          class="icon-btn"
          type="submit"
          disabled={busy || !dirty || !complete}>Save</button
        >
        <button
          class="icon-btn"
          type="button"
          disabled={busy || testing || dirty}
          title={dirty ? "Save first" : undefined}
          onclick={test}>Test</button
        >
        {#if testing}
          <span class="state" role="status">Testing...</span>
        {:else if !dirty && result}
          {#if result.ok}
            <span class="state" role="status"
              >✓ Answered in {Math.max(1, Math.round(result.ms / 1000))} s</span
            >
          {:else}
            <span class="error" role="status">{result.error}</span>
          {/if}
        {/if}
      </div>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      {#if needsKey}<p class="muted">Add your key to use this coach.</p>{/if}
      <p class="muted">
        Where your data goes: {WHERE[provider]}
        <br />
        What is sent: your activities of the last 8 weeks, your weekly running of
        the last year, your health values of the last 4 weeks and their averages over
        the last 8 weeks, your goals and notes, and the current plan.
      </p>
    </form>
  </div>
</div>

<style>
  .field {
    display: grid;
    grid-template-columns: 110px 1fr;
    align-items: center;
    gap: 4px 12px;
  }
  .field:has(.options) {
    align-items: start;
  }
  .label {
    font-size: 13px;
    color: var(--text-2);
  }
  .options {
    display: grid;
    gap: 6px;
  }
  .option {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
  }
  .option input {
    accent-color: var(--accent);
    margin: 0;
    align-self: center;
  }
  .actions {
    align-items: center;
  }
  @media (max-width: 760px) {
    .field {
      grid-template-columns: 1fr;
    }
  }
</style>
