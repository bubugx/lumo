import {
  refreshComputerTeam,
  sourceTeamTaskId,
  teamCall,
  useTeamComputer,
} from "../lib/computer-teams";
import { Input, Textarea } from "@lumo/ui";
import { useRef, useState, type ChangeEvent } from "react";
import { errorText, uid } from "../lib/bridge";
import { refreshCollaboration, sendTeamCommand, type TeamCommand } from "../lib/team-collaboration";
import { Select } from "./Select";

type Receipt = Awaited<ReturnType<typeof sendTeamCommand>>;

export function useTeamAction() {
  const deviceId = useTeamComputer();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const last = useRef<{ body: string; id: string }>(undefined);
  async function submit(
    input: TeamCommand,
    onSuccess?: (receipt: Receipt) => void,
    localId?: string,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const body = JSON.stringify([input, localId]);
    if (!last.current || last.current.body !== body) last.current = { body, id: uid() };
    try {
      const receipt = deviceId
        ? await teamCall<Receipt>(deviceId, "team_collaboration_command", {
            request: { ...input, commandId: last.current.id },
            localId: sourceTeamTaskId(localId, deviceId),
          })
        : await sendTeamCommand(input, localId, last.current.id);
      if (deviceId) await refreshComputerTeam(deviceId).catch(() => {});
      last.current = undefined;
      onSuccess?.(receipt);
    } catch (error) {
      setError(errorText(error));
      await (deviceId ? refreshComputerTeam(deviceId) : refreshCollaboration()).catch(() => {});
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

export function read(form: HTMLFormElement) {
  const values = new FormData(form);
  return (name: string) => String(values.get(name) || "").trim();
}

export function Field({
  name,
  label,
  multiline,
  initial,
  max = 160,
  required = true,
  onChange,
  placeholder,
}: {
  name: string;
  label: string;
  multiline?: boolean;
  initial?: string;
  max?: number;
  required?: boolean;
  onChange?: (value: string) => void;
  placeholder?: string;
}) {
  const props = {
    name,
    defaultValue: initial,
    maxLength: max,
    required,
    placeholder,
    onChange: onChange
      ? (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value)
      : undefined,
  };
  return (
    <label className="team-collaboration-field">
      <span>{label}</span>
      {multiline ? <Textarea {...props} rows={3} /> : <Input {...props} />}
    </label>
  );
}

export function Options({
  name,
  label,
  options,
  initial,
  onChange,
}: {
  name: string;
  label: string;
  options: { value: string; label: string }[];
  initial?: string;
  onChange?: (value: string) => void;
}) {
  const [selected, setSelected] = useState(initial ?? options[0]?.value ?? "");
  const value = options.some((option) => option.value === selected)
    ? selected
    : (options[0]?.value ?? "");
  return (
    <div className="team-collaboration-field">
      <span>{label}</span>
      <Select
        label={label}
        options={options}
        value={value}
        onValueChange={(next) => {
          setSelected(next);
          onChange?.(next);
        }}
      />
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
