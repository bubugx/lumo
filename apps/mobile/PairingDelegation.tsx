import React, { useEffect, useRef, useState } from "react";
import { AppState, Share, StyleSheet, Switch, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  assistedScreenPermissionCapability,
  pairingDelegationCapability,
  type AssistedComputer,
} from "@lumo/protocol";
import { canControlDesktop } from "@lumo/protocol/remote-types";
import type { ConnectionState } from "./connection-types";
import { connection } from "./connection";
import { Action, Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";
import { deviceLayout as d } from "./device-layout";
import {
  invitationUsable,
  requestCanBeAnswered,
  validateInvitation,
  validateInvitationStatus,
  type PairingInvitation,
  type PairingInvitationStatus,
  type PairingConnectionRequest,
  type PairingStatusResponse,
} from "./pairing-delegation";

const invitations = new Map<string, PairingInvitation>();
const statusLabels = {
  active: "等待新电脑请求连接",
  used: "已使用，邀请已失效",
  consumed: "已使用，邀请已失效",
  revoked: "已撤销",
  expired: "已过期",
};
const requestLabels = {
  pending: "等待你确认",
  approved: "已批准",
  rejected: "已拒绝",
  expired: "请求已过期",
};
const at = (time: number) => new Date(time).toLocaleTimeString("zh-CN", { hour12: false });

/** Delegation stays within the selected, already paired host. The code itself
 * grants no trust: a matching, current request still needs an explicit click. */
export function PairingDelegation({ state }: { state: ConnectionState }) {
  const hostId = state.activeDeviceId || "";
  const supported =
    canControlDesktop(state) && state.snapshot.capabilities?.includes(pairingDelegationCapability);
  const canManageScreen = state.snapshot.capabilities?.includes(assistedScreenPermissionCapability);
  const connected = state.status === "connected";
  const [expanded, setExpanded] = useState(false);
  const [invitation, setInvitation] = useState<PairingInvitation>();
  const [status, setStatus] = useState<PairingInvitationStatus>();
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState("");
  const [unverified, setUnverified] = useState(false);
  const [checked, setChecked] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [computers, setComputers] = useState<AssistedComputer[]>();
  const [screenConfirm, setScreenConfirm] = useState<string>();
  const pending = useRef(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const refreshRef = useRef<(readPermissions?: boolean) => Promise<void>>(async () => {});
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  useEffect(() => {
    generation.current++;
    setInvitation(invitations.get(hostId));
    setStatus(undefined);
    setConfirming("");
    setError("");
    setNotice("");
    setUnverified(false);
    setChecked(false);
    setBusy("");
    setShowLink(false);
    setComputers(undefined);
    setScreenConfirm(undefined);
    pending.current = false;
  }, [hostId]);
  const assertHost = () => {
    if (connection.state.activeDeviceId !== hostId || connection.state.status !== "connected")
      throw Error("连接电脑已切换或离线，请重新核对请求。");
    if (
      !canControlDesktop(connection.state) ||
      !connection.state.snapshot.capabilities?.includes(pairingDelegationCapability)
    )
      throw Error("请先在电脑上允许此手机控屏。");
  };
  const requestHost = async <T,>(
    method: string,
    args: Record<string, unknown> = {},
  ): Promise<T> => {
    const version = generation.current;
    const response = await connection.request<T>(method, args);
    if (!alive.current || version !== generation.current)
      throw Error("查看的电脑已变化，请在当前电脑重新核对请求。");
    assertHost();
    return response;
  };
  const perform = async (label: string, work: () => Promise<void>) => {
    if (pending.current) return;
    const version = generation.current;
    pending.current = true;
    setBusy(label);
    setError("");
    setNotice("");
    try {
      assertHost();
      await work();
    } catch (reason) {
      if (alive.current && generation.current === version)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current && generation.current === version) {
        pending.current = false;
        setBusy("");
      }
    }
  };
  const readComputers = async () => {
    if (canManageScreen)
      setComputers(await requestHost<AssistedComputer[]>("pairing_assisted_list"));
  };
  const refresh = async (readPermissions = false) => {
    await perform("refresh", async () => {
      if (readPermissions || (canManageScreen && !computers)) await readComputers();
      const response = await requestHost<PairingStatusResponse>(
        "pairing_invitation_status",
        invitation ? { invitationId: invitation.id } : {},
      );
      if (response.state === "none") {
        setInvitation(undefined);
        setStatus(undefined);
        invitations.delete(hostId);
        setChecked(true);
        setConfirming("");
        setUnverified(false);
        return;
      }
      const restored = response.invitation ? validateInvitation(response.invitation) : invitation;
      if (!restored) throw Error("当前邀请缺少可核对信息，请重新生成临时邀请。");
      const value = validateInvitationStatus(response, restored.id);
      if (!invitation) setInvitation(restored);
      setStatus(value);
      setUnverified(false);
      setNow(Date.now());
      setChecked(true);
      if (value.state === "active") invitations.set(hostId, restored);
      if (value.state !== "active") invitations.delete(hostId);
    });
  };
  refreshRef.current = refresh;
  useEffect(() => {
    if (!expanded || !connected || !supported) return;
    void refreshRef.current(true);
    const timer = setInterval(() => {
      setNow(Date.now());
      if (AppState.currentState === "active") void refreshRef.current();
    }, 5000);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void refreshRef.current(true);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [expanded, invitation?.id, connected, supported, canManageScreen]);
  const setDesktopControl = (item: AssistedComputer, enabled: boolean) =>
    void perform("screen", async () => {
      setScreenConfirm(undefined);
      try {
        setComputers(
          await requestHost<AssistedComputer[]>("pairing_assisted_screen_set", {
            channel: item.channel,
            enabled,
          }),
        );
      } catch (reason) {
        await readComputers().catch(() => {});
        throw reason;
      }
    });
  const create = () =>
    void perform("create", async () => {
      const value = validateInvitation(
        await requestHost<PairingInvitation>("pairing_invitation_create", {
          ttlSeconds: 300,
        }),
      );
      invitations.set(hostId, value);
      setInvitation(value);
      setStatus(undefined);
      setChecked(true);
      setConfirming("");
      setUnverified(false);
      setNow(Date.now());
    });
  const respond = (request: PairingConnectionRequest, approve: boolean) =>
    void perform(`${approve ? "approve" : "reject"}:${request.id}`, async () => {
      if (!invitation || !status || !requestCanBeAnswered(invitation, status, request))
        throw Error("请求已过期或状态变化，请先重新读取。");
      const latest = validateInvitationStatus(
        await requestHost<PairingInvitationStatus>("pairing_invitation_status", {
          invitationId: invitation.id,
        }),
        invitation.id,
      );
      setStatus(latest);
      const current = latest.requests.find((item) => item.id === request.id);
      if (
        !current ||
        current.fingerprint !== request.fingerprint ||
        !requestCanBeAnswered(invitation, latest, current)
      )
        throw Error("请求设备或指纹已变化，请重新核对后操作。");
      try {
        await requestHost("pairing_request_respond", {
          invitationId: invitation.id,
          requestId: current.id,
          fingerprint: current.fingerprint,
          approve,
        });
        const confirmed = validateInvitationStatus(
          await requestHost<PairingInvitationStatus>("pairing_invitation_status", {
            invitationId: invitation.id,
          }),
          invitation.id,
        );
        setStatus(confirmed);
        setConfirming("");
        setUnverified(false);
        if (confirmed.state !== "active") invitations.delete(hostId);
        setNotice(
          approve ? "已提交批准，请以当前请求回执为准。" : "已提交拒绝，请以当前请求回执为准。",
        );
      } catch (reason) {
        setConfirming("");
        setUnverified(true);
        throw Error(
          `未能核实授权结果，请先刷新请求；不会自动重复批准。${reason instanceof Error ? reason.message : String(reason)}`,
        );
      }
      if (approve) await readComputers();
    });
  const usable = invitation && invitationUsable(invitation, status, now);
  const requests = status?.requests || [];
  if (!supported) return null;
  return (
    <View style={[d.divider, s.root]} testID="pairing-delegation">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="让另一台电脑连接这台电脑"
        accessibilityState={{ expanded }}
        onPress={() => {
          setExpanded(!expanded);
          setScreenConfirm(undefined);
        }}
        style={s.heading}
      >
        <Ionicons name="link-outline" size={19} color={colors.accent} />
        <View style={{ flex: 1 }}>
          <Text style={d.label}>让另一台电脑连接</Text>
        </View>
        <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.muted} />
      </Pressable>
      {expanded && (
        <View style={s.content}>
          {canManageScreen && computers !== undefined && (
            <View style={s.authorized}>
              <Text style={d.heading}>已配对电脑</Text>
              {computers.map((item) => (
                <View key={item.channel} style={s.request}>
                  <View style={d.row}>
                    <View style={s.computer}>
                      <Text numberOfLines={1} style={d.label}>
                        {item.name}
                      </Text>
                      <Text style={d.caption}>
                        {item.revokePending
                          ? "解除授权待确认"
                          : item.desktopAuthorized
                            ? "控屏已开启"
                            : "控屏已关闭"}
                      </Text>
                    </View>
                    <Switch
                      accessibilityLabel={`允许「${item.name}」控屏`}
                      value={item.desktopAuthorized && !item.revokePending}
                      disabled={!connected || !!busy || item.revokePending}
                      onValueChange={(enabled) =>
                        enabled ? setScreenConfirm(item.channel) : setDesktopControl(item, false)
                      }
                    />
                  </View>
                  {screenConfirm === item.channel && (
                    <View style={s.confirmation}>
                      <Text style={d.body}>
                        允许「{item.name}」查看当前电脑的各显示器，并使用鼠标和键盘操作？
                      </Text>
                      <View style={s.actions}>
                        <Action
                          title="取消"
                          secondary
                          onPress={() => setScreenConfirm(undefined)}
                        />
                        <Action
                          title="允许控屏"
                          disabled={!connected || !!busy || item.revokePending}
                          onPress={() => setDesktopControl(item, true)}
                        />
                      </View>
                    </View>
                  )}
                </View>
              ))}
              <Action
                title="刷新已配对电脑"
                secondary
                compact
                disabled={!connected || !!busy}
                onPress={() => void perform("refresh", readComputers)}
              />
            </View>
          )}
          {!invitation ? (
            <>
              {busy === "refresh" && !checked && (
                <Text style={d.caption} accessibilityLiveRegion="polite">
                  正在核对已有临时邀请…
                </Text>
              )}
              <Action
                title={busy === "create" ? "正在生成邀请…" : "生成 5 分钟连接邀请"}
                icon="link-outline"
                disabled={!connected || Boolean(busy)}
                onPress={create}
              />
              {error && (
                <Action
                  title="重新核对已有邀请"
                  secondary
                  disabled={!connected || Boolean(busy)}
                  onPress={() => void refresh()}
                />
              )}
            </>
          ) : (
            <>
              <View style={s.invitation} testID="pairing-invitation">
                <Text style={s.invitationTitle}>单次邀请</Text>
                <Text style={d.caption}>
                  {status ? statusLabels[status.state] : "正在核对请求状态"} · 有效至{" "}
                  {at(invitation.expiresAt)}
                </Text>
                {usable && (
                  <>
                    {invitation.code && (
                      <Text selectable style={s.code}>
                        {invitation.code}
                      </Text>
                    )}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={showLink ? "收起临时连接链接" : "查看临时连接链接"}
                      onPress={() => setShowLink(!showLink)}
                      style={s.linkDisclosure}
                    >
                      <Text style={d.link}>
                        {showLink ? "收起临时连接链接" : "查看临时连接链接"}
                      </Text>
                    </Pressable>
                    {showLink && (
                      <Text selectable style={s.fullLink}>
                        {invitation.link}
                      </Text>
                    )}
                    <View style={s.actions}>
                      <Action
                        title="复制连接链接"
                        icon="copy-outline"
                        secondary
                        disabled={!connected || Boolean(busy)}
                        onPress={() =>
                          void Clipboard.setStringAsync(invitation.link).then(
                            () => setNotice("已复制链接"),
                            (reason) => setError(String(reason)),
                          )
                        }
                      />
                      <Action
                        title="分享链接"
                        icon="share-outline"
                        secondary
                        disabled={!connected || Boolean(busy)}
                        onPress={() =>
                          void Share.share({
                            message: invitation.link,
                            title: `${invitation.targetDeviceName} 的临时连接邀请`,
                          }).catch((reason) => setError(String(reason)))
                        }
                      />
                    </View>
                  </>
                )}
              </View>
              {usable && <Text style={d.caption}>在新电脑的「添加电脑」中粘贴链接。</Text>}
              <View style={s.requestsHeading}>
                <Text style={d.label}>
                  连接请求 {requests.filter((request) => request.state === "pending").length}
                </Text>
                <Action
                  title={busy === "refresh" ? "正在核对…" : "刷新请求"}
                  secondary
                  compact
                  disabled={!connected || Boolean(busy)}
                  onPress={() => void refresh()}
                />
              </View>
              {requests.map((request) => {
                const canRespond =
                  connected &&
                  !busy &&
                  !unverified &&
                  Boolean(status && requestCanBeAnswered(invitation, status, request, now));
                return (
                  <View key={request.id} style={s.request} testID={`pairing-request-${request.id}`}>
                    <View style={s.requestTitle}>
                      <Ionicons name="desktop-outline" size={18} color={colors.secondary} />
                      <Text style={[d.label, { flex: 1 }]}>
                        {request.deviceName || "未命名设备"}
                      </Text>
                      <Text style={d.caption}>{requestLabels[request.state] || "状态待核实"}</Text>
                    </View>
                    <Text style={d.caption}>
                      {request.platform || "系统未记录"} · 请求于 {at(request.requestedAt)}
                    </Text>
                    <Text style={d.body}>
                      申请权限：{request.scopeDescription || "未记录，无法批准"}
                    </Text>
                    <Text style={d.caption}>设备公钥指纹</Text>
                    <Text selectable style={s.fingerprint}>
                      {request.fingerprint || "未记录，无法批准"}
                    </Text>
                    {request.state === "pending" && (
                      <>
                        {confirming === request.id ? (
                          <View style={s.confirmation}>
                            <Text style={d.body}>核对新电脑显示的指纹后批准。</Text>
                            <View style={s.actions}>
                              <Action
                                title="取消"
                                secondary
                                disabled={Boolean(busy)}
                                onPress={() => setConfirming("")}
                              />
                              <Action
                                title={busy.startsWith("approve:") ? "正在批准…" : "批准此电脑连接"}
                                disabled={!canRespond}
                                onPress={() => respond(request, true)}
                              />
                            </View>
                          </View>
                        ) : (
                          <View style={s.actions}>
                            <Action
                              title={busy.startsWith("reject:") ? "正在拒绝…" : "拒绝"}
                              secondary
                              disabled={!canRespond}
                              onPress={() => respond(request, false)}
                            />
                            <Action
                              title="核对并批准"
                              disabled={!canRespond}
                              onPress={() => setConfirming(request.id)}
                            />
                          </View>
                        )}
                      </>
                    )}
                  </View>
                );
              })}
              {!requests.length && (
                <Text style={d.caption}>
                  {usable ? "尚未收到新电脑的连接请求。" : "邀请已结束，可以重新生成。"}
                </Text>
              )}
              {usable ? (
                <Action
                  title={busy === "revoke" ? "正在撤销…" : "撤销临时邀请"}
                  secondary
                  disabled={!connected || Boolean(busy)}
                  onPress={() =>
                    void perform("revoke", async () => {
                      await requestHost("pairing_invitation_revoke", {
                        invitationId: invitation.id,
                      });
                      invitations.delete(hostId);
                      setStatus({
                        invitationId: invitation.id,
                        expiresAt: invitation.expiresAt,
                        state: "revoked",
                        requests,
                      });
                      setConfirming("");
                    })
                  }
                />
              ) : (
                <Action
                  title="重新生成临时邀请"
                  disabled={!connected || Boolean(busy)}
                  onPress={create}
                />
              )}
            </>
          )}
          {notice && (
            <Text style={s.notice} accessibilityLiveRegion="polite">
              {notice}
            </Text>
          )}
          {error && (
            <Text style={d.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { marginTop: 8, paddingTop: 12 },
  heading: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 48 },
  content: { gap: 12, paddingTop: 12 },
  authorized: { gap: 8 },
  computer: { flex: 1, minWidth: 0 },
  invitation: { backgroundColor: colors.canvas, borderRadius: 9, padding: 12, gap: 7 },
  invitationTitle: { fontSize: 14, lineHeight: 21, fontWeight: "600", color: colors.text },
  code: { fontSize: 15, lineHeight: 23, color: colors.text, paddingVertical: 5 },
  linkDisclosure: { minHeight: 36, justifyContent: "center" },
  fullLink: { fontSize: 11, lineHeight: 18, color: colors.secondary },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  requestsHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  request: { borderWidth: 1, borderColor: colors.border, borderRadius: 9, padding: 12, gap: 8 },
  requestTitle: { flexDirection: "row", alignItems: "center", gap: 7 },
  fingerprint: { color: colors.text, fontSize: 12, lineHeight: 19 },
  confirmation: { gap: 10, paddingTop: 7 },
  notice: { color: colors.secondary, fontSize: 12, lineHeight: 19 },
});
