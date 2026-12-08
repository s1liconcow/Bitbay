import { h } from "preact";
import { useRef, useState } from "preact/hooks";
import { themes, brandIdentity, accentColors } from "../public/branding.js";
import { Button, I } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";

async function readLogo(file) {
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw Error("Choose a PNG, JPEG or WebP image up to 5 MB.");
  let image;
  try {
    image = await createImageBitmap(file);
    const scale = Math.min(1, 144 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    throw Error("This image could not be opened. Choose another file.");
  } finally {
    image?.close();
  }
}

export function Appearance({ data, user, mutate, notify }) {
  const [draft, setDraft] = useState({}),
    [uploading, setUploading] = useState(false),
    [error, setError] = useState("");
  const fileVersion = useRef(0),
    picker = useRef();
  const editable = user.demo || ["owner", "admin"].includes(user.role);
  const settings = { ...data.branding, ...draft };
  const preview = brandIdentity({
    ...settings,
    logo: "",
    accent: /^#[0-9a-f]{6}$/i.test(settings.accent) ? settings.accent : "",
  });
  const mark =
    draft.logo !== undefined
      ? draft.logo || preview.mark
      : brandIdentity(settings, user.workspaceId).mark;
  const dirty = Object.entries(draft).some(
    ([key, value]) => value !== data.branding[key],
  );
  function change(key, value) {
    setDraft((old) => ({ ...old, [key]: value }));
  }
  async function chooseFile(event) {
    const file = event.currentTarget.files[0];
    if (!file) return;
    event.currentTarget.value = "";
    const version = ++fileVersion.current;
    setUploading(true);
    setError("");
    try {
      const logo = await readLogo(file);
      if (version === fileVersion.current) change("logo", logo);
    } catch (e) {
      if (version === fileVersion.current) setError(e.message);
    } finally {
      if (version === fileVersion.current) setUploading(false);
    }
  }
  return (
    <div class="appearance">
      <Form
        label="Save appearance"
        disabled={!editable || !dirty || uploading}
        submit={async () => {
          await mutate("workspace.branding", draft);
          setDraft({});
          notify("Workspace appearance saved.");
        }}
      >
        <fieldset class="appearance-group" disabled={!editable}>
          <legend>Workspace theme</legend>
          <div class="theme-choices">
            {Object.entries(themes).map(([id, preset]) => (
              <label class="theme-choice" key={id}>
                <input
                  type="radio"
                  name="theme"
                  value={id}
                  checked={settings.theme === id}
                  onChange={() => change("theme", id)}
                />
                <span class={"theme-sample sample-" + id} aria-hidden="true">
                  <img class="specimen-mark" src={preset.mark} alt="" />
                  <b>{preset.name}</b>
                </span>
                <span class="theme-caption">
                  <span>
                    <strong>{preset.name}</strong>
                    <small>{preset.description}</small>
                  </span>
                  <span class="selection-ring" aria-hidden="true">
                    <I n="check" size={12} />
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset class="appearance-group brand-fields" disabled={!editable}>
          <legend>Brand identity</legend>
          <div class="identity-controls">
            <Field label="Wordmark">
              <input
                value={settings.name}
                maxLength={48}
                placeholder="Bitbay"
                onInput={(e) => change("name", e.currentTarget.value)}
              />
            </Field>
            <div class="field">
              <label for="brand-color">Accent color</label>
              <div class="color-controls">
                <input
                  type="color"
                  aria-label="Choose accent color"
                  value={preview.accent}
                  onInput={(e) => change("accent", e.currentTarget.value)}
                />
                <input
                  id="brand-color"
                  type="text"
                  value={settings.accent}
                  placeholder={themes[settings.theme].accent}
                  pattern="#[a-fA-F0-9]{6}"
                  maxLength={7}
                  title="Six-digit hex color"
                  onInput={(e) => change("accent", e.currentTarget.value)}
                />
                {settings.accent && (
                  <button type="button" onClick={() => change("accent", "")}>
                    Reset
                  </button>
                )}
              </div>
            </div>
            <div class="field">
              <span>Workspace logo</span>
              <div class="logo-controls">
                <Button
                  type="button"
                  icon="plus"
                  onClick={() => picker.current.click()}
                >
                  {uploading ? "Reading image…" : "Upload logo"}
                </Button>
                <input
                  ref={picker}
                  type="file"
                  hidden
                  aria-label="Workspace logo file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={chooseFile}
                />
                {settings.logo && (
                  <button
                    type="button"
                    onClick={() => {
                      fileVersion.current++;
                      setUploading(false);
                      setError("");
                      change("logo", "");
                    }}
                  >
                    Use theme mark
                  </button>
                )}
              </div>
              <small>PNG, JPEG or WebP · up to 5 MB</small>
              {error && (
                <span role="alert" class="form-error">
                  {error}
                </span>
              )}
            </div>
          </div>
          <div
            class={"brand-proof proof-" + settings.theme}
            style={accentColors(preview)}
          >
            <small>Workspace preview</small>
            <div>
              <img src={mark} alt="" />
              <strong>{preview.name}</strong>
            </div>
            <span>
              <i />
              {data.workspace || "Workspace"}
            </span>
          </div>
        </fieldset>
        {!editable && (
          <p class="note">
            Workspace owners and admins can change these settings.
          </p>
        )}
      </Form>
    </div>
  );
}
