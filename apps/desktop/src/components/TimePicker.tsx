import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
import { Clock3, ChevronDown } from "lucide-react";
import { Popover } from "./Popover";
import { Select } from "./Select";
const options = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    value: String(i).padStart(2, "0"),
    label: String(i).padStart(2, "0"),
  }));
export function TimePicker({
  value,
  onChange,
  label = translate("执行时间", "Execution time"),
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hour, minute] = /^\d{2}:\d{2}$/.test(value) ? value.split(":") : ["09", "00"];
  return (
    <Popover
      label={translate("选择{0}", "Select {0}", label)}
      open={open}
      onOpenChange={setOpen}
      className="time-picker-popover"
      trigger={
        <UiButton type="button" className="date-time-trigger" aria-label={label}>
          <Clock3 size={15} />
          <span>
            {hour}:{minute}
          </span>
          <ChevronDown size={13} />
        </UiButton>
      }
    >
      <div className="date-time-clock">
        <Clock3 size={15} />
        <Select
          label={translate("{0}小时", "DateTimePicker {0} hours", label)}
          value={hour}
          options={options(24)}
          onValueChange={(h) => onChange(`${h}:${minute}`)}
        />
        <span>:</span>
        <Select
          label={translate("{0}分钟", "{0} minutes", label)}
          value={minute}
          options={options(60)}
          onValueChange={(m) => onChange(`${hour}:${m}`)}
        />
      </div>
      <div className="date-time-footer">
        <UiButton type="button" className="date-time-confirm" onClick={() => setOpen(false)}>
          {translate("确定", "OK")}
        </UiButton>
      </div>
    </Popover>
  );
}
