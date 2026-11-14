import { Button, Textarea } from "@lumo/ui";
import { Check } from "lucide-react";
import { useId } from "react";
import "../question-interaction.css";

export type AnswerOption = { label: string; description?: string };

/** Keep the selected answer when the user adds details. */
export function composeQuestionAnswer(choice: string, details: string) {
  const selected = choice.trim(),
    extra = details.trim();
  return selected && extra
    ? `${selected}\n\n补充说明：${extra}`
    : selected || extra;
}

export function QuestionAnswerFields({
  options,
  choice,
  details,
  onChoice,
  onDetails,
  disabled = false,
}: {
  options: AnswerOption[];
  choice: string;
  details: string;
  onChoice: (value: string) => void;
  onDetails: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="answer-fields">
      {options.length > 0 && (
        <fieldset className="answer-choices" disabled={disabled}>
          <legend>选择答案</legend>
          <div className="answer-choice-list">
            {options.map((option, index) => (
              <Button
                type="button"
                className="answer-choice lumo-field-trigger"
                key={`${index}-${option.label}`}
                aria-pressed={choice === option.label}
                disabled={disabled}
                onClick={() =>
                  onChoice(choice === option.label ? "" : option.label)
                }
              >
                <span className="answer-choice-index" aria-hidden="true">
                  {option.label.match(/^([A-Z])\s*[|｜]/)?.[1] || index + 1}
                </span>
                <span className="answer-choice-content">
                  <span>{option.label.replace(/^[A-Z]\s*[|｜]\s*/, "")}</span>
                  {option.description && <small>{option.description}</small>}
                </span>
                <span className="answer-choice-check" aria-hidden="true">
                  {choice === option.label && <Check size={12} />}
                </span>
              </Button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="answer-details">
        <label htmlFor={id}>{choice ? "补充说明（可选）" : "你的回答"}</label>
        <Textarea
          id={id}
          aria-describedby={`${id}-hint`}
          value={details}
          onChange={(event) => onDetails(event.target.value)}
          maxLength={12000}
          rows={3}
          placeholder={choice ? "补充平台、范围或其他要求…" : "写下你的回答…"}
          disabled={disabled}
        />
        <span className="answer-input-hint" id={`${id}-hint`}>
          {options.length
            ? "可选择一个答案，也可以直接填写。"
            : "填写后提交，Agent 将根据你的回答继续。"}
        </span>
      </div>
    </div>
  );
}
