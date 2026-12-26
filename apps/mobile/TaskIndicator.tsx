import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { sessionResultReadCapability } from "@lumo/protocol/remote-types";
import type { MobileSession } from "./connection-types";
import { connection } from "./connection";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { taskArchived } from "./task-center-state";

type ResultIndicator = {
  kind: "completed" | "error";
  id: string;
  run: string;
  resultId?: string;
};
type Indicator = { kind: "running" | "approval" | "review" } | ResultIndicator;

export const indicatorLabels = {
  get running() {
    return localize("执行中", "Running");
  },
  get approval() {
    return localize("待授权", "Awaiting authorization");
  },
  get review() {
    return localize("待审核", "Awaiting review");
  },
  get completed() {
    return localize("执行成功", "Execution succeeded");
  },
  get error() {
    return localize("执行异常", "Execution error");
  },
};

export function TaskIndicator({ kind }: { kind: Indicator["kind"] }) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const dotColors = {
    approval: colors.warning,
    review: colors.warning,
    completed: colors.mint,
    error: colors.danger,
  };
  return (
    <View aria-hidden style={styles.sessionStatus} testID={`task-indicator-${kind}`}>
      {kind === "running" ? (
        <ActivityIndicator
          size="small"
          color={colors.secondary}
          style={{ transform: [{ scale: 0.7 }] }}
        />
      ) : (
        <View style={[styles.statusDot, { backgroundColor: dotColors[kind] }]} />
      )}
    </View>
  );
}

function activeIndicator(session: MobileSession) {
  if (
    session.status === "approval" ||
    session.pendingApprovals?.length ||
    session.teamRun?.status === "waiting"
  )
    return { kind: "approval" } as const;
  if (session.busy || session.status === "thinking" || session.status === "running")
    return { kind: "running" } as const;
  if (session.status === "review" || (session.needsReview && session.status !== "error"))
    return { kind: "review" } as const;
}

export const sessionActive = (session: MobileSession) => !!activeIndicator(session);

function sessionIndicator(session: MobileSession): Indicator | undefined {
  if (session.archivedAt) return;
  const active = activeIndicator(session);
  if (active) return active;
  if (session.result?.viewed) return;
  const last = session.messages.at(-1);
  const failed = session.result
    ? session.result.kind === "error"
    : session.status === "error" ||
      session.teamRun?.status === "error" ||
      (session.status === "idle" && last?.status === "error");
  if (!failed && session.status !== "completed") return;
  return {
    kind: failed ? "error" : "completed",
    id: `session:${session.id}`,
    run:
      session.resultRunId ||
      last?.runId ||
      last?.id ||
      session.teamRun?.id ||
      String(session.created),
    resultId: session.result?.id,
  };
}

function inboxIndicator(item: TaskInboxItem): Indicator | undefined {
  if (taskArchived(item)) return;
  const stage = taskInboxStage(item);
  if (stage === "review") return { kind: "review" };
  if (stage === "running" && (item.executionWaiting || item.executionStatus === "approval"))
    return { kind: "approval" };
  if (stage !== "done" && item.executionStatus !== "error")
    return stage === "running" && !item.controlPending ? { kind: "running" } : undefined;
  return {
    kind: stage === "done" ? "completed" : "error",
    id: `task:${item.id}`,
    run: item.runId || String(item.management?.attempt ?? item.revision),
  };
}

const storageKey = "lumo.viewed-task-results.v1";

export function useTaskIndicators(deviceId?: string) {
  const [viewed, setViewed] = useState<Record<string, string>>({});
  const lastSessionReceipt = useRef<string | undefined>(undefined);
  useEffect(() => {
    void AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!raw) return;
        const saved = JSON.parse(raw);
        setViewed((current) => ({ ...saved, ...current }));
      })
      .catch(() => {});
  }, []);

  // Keep only the last viewed outcome for each row, scoped to the paired computer.
  const result = (indicator: ResultIndicator) => ({
    key: JSON.stringify([deviceId, indicator.id]),
    value: JSON.stringify([indicator.kind, indicator.resultId ?? indicator.run]),
  });
  const isViewed = (indicator?: Indicator) => {
    if (!indicator || !("id" in indicator)) return false;
    const { key, value } = result(indicator);
    return (
      viewed[key] === value ||
      (!!indicator.resultId && viewed[key] === JSON.stringify([indicator.kind, indicator.run]))
    );
  };
  const markViewed = (indicator?: Indicator) => {
    if (!indicator || !("id" in indicator)) return;
    const { key, value } = result(indicator);
    if (viewed[key] === value) return;
    const change = { [key]: value };
    setViewed((current) => ({ ...current, ...change }));
    void AsyncStorage.mergeItem(storageKey, JSON.stringify(change)).catch(() => {});
  };
  const markSessionViewed = (session: MobileSession) => {
    if (
      session.result &&
      (session.messageView === "preview" ||
        session.historyVersion !== session.detailVersion ||
        (session.messageTotal && !session.messages.length))
    )
      return;
    const indicator = sessionIndicator(session);
    if (!indicator || !("id" in indicator)) return;
    markViewed(indicator);
    const device = deviceId ? connection.snapshotFor(deviceId) : undefined;
    if (
      deviceId &&
      indicator.resultId &&
      device?.snapshot.capabilities?.includes(sessionResultReadCapability)
    ) {
      // Keep live snapshots of the same result from sending the receipt again.
      const receipt = JSON.stringify([
        deviceId,
        device.connectionEpoch,
        session.id,
        indicator.resultId,
      ]);
      if (lastSessionReceipt.current === receipt) return;
      lastSessionReceipt.current = receipt;
      void connection
        .requestToDevice(deviceId, "mark_session_viewed", {
          sessionId: session.id,
          resultId: indicator.resultId,
        })
        .catch(() => {
          if (lastSessionReceipt.current === receipt) lastSessionReceipt.current = undefined;
        });
    }
  };
  return {
    session: sessionIndicator,
    task: inboxIndicator,
    isViewed,
    markViewed,
    markSessionViewed,
  };
}

export type TaskIndicators = ReturnType<typeof useTaskIndicators>;
