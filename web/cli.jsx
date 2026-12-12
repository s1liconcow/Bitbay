import { h, render } from "preact";
import { useState } from "preact/hooks";
import { CliSetup } from "./cli-setup.jsx";

function CliGuide() {
  const platform = useState(null);
  return <CliSetup platform={platform} />;
}

render(<CliGuide />, document.getElementById("cli-guide"));
