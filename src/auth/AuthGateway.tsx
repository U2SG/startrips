import {
  createContext,
  useEffect,
  useContext,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { IconArrowNarrowRight, IconChevronDown, IconUserCircle } from "@tabler/icons-react";
import { StartripsBrandLoader, StartripsJourneyCue, StartripsWordmark } from "../brand/StartripsBrandMark";
import { StartripsSignatureMoment, useStartripsSignatureMoment } from "../brand/StartripsSignatureMoment";
import { AtlasNeedle } from "../journey/AtlasNeedle";
import { useCompactMobileLayout } from "../journey/mobileLayout";
import { useMobileSurfaceHistory } from "../journey/useMobileSurfaceHistory";
import { useModalFocus } from "../journey/useModalFocus";
import { usePersistentEarth } from "../scene/LivingAtlasGlobe";
import { AtlasViewProvider, createOwnerAtlasView } from "../journey/atlasView";
import {
  accountSurfaceFromLocationSearch,
  accountSurfaceTitle,
  isAccountEmailChangeSurface,
  isAccountFormSurface,
  isAccountPasswordSurface,
  nextPasswordLinkSurface,
  passwordLinkSurfaceText,
  previousAccountSurface,
  shouldActivateAccountSheetFocus,
  shouldOpenDockForRevealedPanel,
  shouldRenderStandaloneAccountDock,
  EXPIRED_PASSWORD_LINK_QUERY,
  type AccountSurface,
} from "./accountSurface";
import {
  AccountIdentityRefusal,
  accountIdentityRefusalText,
  beginProviderBind,
  bindableProviders,
  finishProviderBind,
  loadAccountIdentities,
  loadSignInProviders,
  nativeGoogleLoginUrl,
  readProviderBindReturn,
  socialSignInErrorText,
  unlinkProviderIdentity,
  type AccountIdentityList,
  type ProviderBindReturn,
} from "./accountIdentityLink";
import {
  AccountPasswordRefusal,
  accountPasswordRefusalText,
  loadAccountIdentityMethods,
  requestSetPasswordLink,
  resolveAccountPasswordState,
  submitAccountPasswordChange,
  type AccountPasswordState,
} from "./accountPassword";
import {
  AccountEmailChangeRefusal,
  accountEmailChangeRefusalSurface,
  accountEmailChangeRefusalText,
  accountEmailChangeSurface,
  cancelAccountEmailChange,
  canStartAccountEmailChange,
  consumeAccountEmailChangeProof,
  isRetryableAccountEmailChangeProofError,
  loadAccountEmailChange,
  readAccountEmailChangeProof,
  startAccountEmailChange,
  type AccountEmailChangeView,
} from "./accountEmailChange";
import {
  EarthExperienceMenuEntry,
  earthExperienceEntryBusy,
  nextEarthExperience,
  useEarthExperiencePreference,
} from "../journey/EarthExperienceProvider";
import { MediaPresentationMenuEntry } from "../journey/mediaPresentation";
import { MobileClassicViewMenuEntry } from "../journey/MobileClassicViewMenuEntry";
import { authClient } from "./auth-client";
import { authExceptionEvent, authFormReducer, authProviderErrorEvent, authServiceErrorEvent, authVerificationCallbackURL, createAuthFormState, withAuthRequestBoundary, type AuthFormEvent, type AuthFormState } from "./authFormState";
import { resolvePasswordResetOutcome, type PasswordResetOutcome } from "./passwordResetOutcome";
import {
  canReadCurrentAtlasEarly,
  gateFromCurrentAtlas,
  gateFromOrganizationList,
  readCurrentAtlas,
  type GateState,
} from "./workspaceGate";

const AtlasCinematicContext = createContext<(active: boolean) => void>(() => undefined);

export function useAtlasCinematicIsolation() {
  return useContext(AtlasCinematicContext);
}

const MobileAccountSlotContext = createContext<(host: HTMLElement | null) => void>(() => undefined);

export function MobileAccountActionSlot() {
  const setHost = useContext(MobileAccountSlotContext);
  return <span className="mobile-v2__account-slot" ref={setHost} />;
}

async function responseError(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null) as {
    error?: string;
    message?: string;
  } | null;
  return payload?.message || payload?.error || `Request failed (${response.status})`;
}

function useReducedMotionPreference() {
  const [reduced, setReduced] = useState(() => (
    typeof window !== "undefined"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ));

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return reduced;
}

function LoginV3Scene({ handoff = false, forceReady = false, lightweight = false }: {
  handoff?: boolean;
  forceReady?: boolean;
  lightweight?: boolean;
}) {
  const persistentEarth = usePersistentEarth();
  const reduceMotion = useReducedMotionPreference();
  const [earthMode, setEarthMode] = useState<"archiveBurst" | "particleSphere">(
    reduceMotion || forceReady || handoff ? "particleSphere" : "archiveBurst",
  );

  useEffect(() => {
    if (reduceMotion || forceReady || handoff) {
      setEarthMode("particleSphere");
      return;
    }
    setEarthMode("archiveBurst");
    const timer = window.setTimeout(() => setEarthMode("particleSphere"), 500);
    return () => window.clearTimeout(timer);
  }, [reduceMotion, forceReady, handoff]);

  useEffect(() => {
    persistentEarth.setLoginPresentation({ mode: earthMode, reduceMotion });
  }, [earthMode, persistentEarth, reduceMotion]);

  // The login stage also covers session checks. Only a visible sign-in or
  // chooser owns the instrument, never the outgoing handoff copy.
  useEffect(() => {
    if (handoff || lightweight) return;
    persistentEarth.setLoginSceneVisible(true);
    return () => persistentEarth.setLoginSceneVisible(false);
  }, [handoff, lightweight, persistentEarth]);

  const classes = [
    "auth-v3-scene",
    handoff ? "is-handoff" : "",
    forceReady ? "is-ready" : "",
    reduceMotion ? "is-reduced-motion" : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      className={classes}
      data-login-v3-scene="true"
      data-login-v3-handoff={handoff ? "true" : "false"}
      aria-hidden="true"
    >
      <div className="auth-v3-scene__earth" data-login-v3-earth-mode={earthMode}>
        {lightweight ? <div className="auth-v3-scene__qa-earth" /> : null}
      </div>
      <div className="auth-v3-scene__cyan-beam" />
      <div className="auth-v3-scene__warm-glow" />
      <div className="auth-v3-scene__space-haze" />
      <div className="auth-v3-scene__vignette" />
    </div>
  );
}

function AuthForm({ onAuthenticated, handoff = false, forceReady = false, lightweightScene = false }: {
  onAuthenticated: () => void;
  handoff?: boolean;
  forceReady?: boolean;
  lightweightScene?: boolean;
}) {
  // #346: an expired set-password link is often opened in another browser, or
  // after the session ended. That person lands here rather than in the account
  // surface, so the same marker opens the mode that can send them a new link
  // instead of a sign-in form they have no password for.
  const [formState, setFormState] = useState<AuthFormState>(() => createAuthFormState(
    accountSurfaceFromLocationSearch(window.location.search) ? "forgot" : "sign-in",
  ));
  const formStateRef = useRef(formState);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const authRequestAbortRef = useRef<{ requestId: number; controller: AbortController } | null>(null);
  const { mode, message, tone: messageTone } = formState;
  const pending = formState.status === "submitting";
  const verificationCallbackURL = authVerificationCallbackURL(window.location);

  function transition(event: AuthFormEvent): AuthFormState {
    const next = authFormReducer(formStateRef.current, event);
    if (next !== formStateRef.current) {
      formStateRef.current = next;
      setFormState(next);
    }
    return next;
  }

  function beginSubmission(): AuthFormState | null {
    const current = formStateRef.current;
    const next = authFormReducer(current, { type: "submit" });
    if (next === current) return null;
    formStateRef.current = next;
    setFormState(next);
    return next;
  }

  function startRequestBoundary(requestId: number): AbortController {
    const controller = new AbortController();
    authRequestAbortRef.current = { requestId, controller };
    return controller;
  }

  function clearRequestBoundary(requestId: number) {
    if (authRequestAbortRef.current?.requestId === requestId) authRequestAbortRef.current = null;
  }

  function cancelPendingRequest() {
    const active = authRequestAbortRef.current;
    if (!active || formStateRef.current.status !== "submitting" || active.requestId !== formStateRef.current.requestId) return;
    active.controller.abort();
  }

  useEffect(() => () => {
    authRequestAbortRef.current?.controller.abort();
  }, []);

  useEffect(() => {
    if (formState.status !== "validation-error") return;
    const frame = window.requestAnimationFrame(() => emailInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [formState.requestId, formState.status]);

  // #349: which providers this deployment configured. An unconfigured one is
  // absent from the server entirely, so the button simply never renders --
  // there is no disabled placeholder promising a sign-in that cannot happen.
  const [signInProviders, setSignInProviders] = useState<string[]>([]);
  const [introSkipped, setIntroSkipped] = useState(false);
  const presentationReady = forceReady || handoff || introSkipped;

  function changeMode(nextMode: "sign-in" | "sign-up" | "forgot") {
    if (nextMode === mode) return;
    setPassword("");
    setPasswordVisible(false);
    transition({ type: "switch-mode", mode: nextMode });
  }

  useEffect(() => {
    let cancelled = false;
    void loadSignInProviders()
      .then((providers) => { if (!cancelled) setSignInProviders(providers); })
      .catch(() => { if (!cancelled) setSignInProviders([]); });
    return () => { cancelled = true; };
  }, []);

  // A refused provider sign-in comes back as a redirect carrying a code, not
  // as a rejected promise. `account_not_linked` is the one that matters: the
  // address is already an Account nobody has bound this provider to, and the
  // person needs to be told the route that works rather than to retry.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    if (!code) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    transition({ type: "validation-error", requestId: formStateRef.current.requestId, message: socialSignInErrorText(code) || "登录未完成，请重试。" });
  }, []);

  // #349 keeps registration, sign-in and binding three separate intents. The
  // provider is configured with `disableImplicitSignUp`, so the server creates
  // an Account only for a call that asked to register; a sign-in with an
  // unrecognised Google subject comes back refused as `signup_disabled`
  // instead of quietly registering one.
  async function signInWithProvider(providerId: "google", requestSignUp: boolean) {
    const nativeUrl = nativeGoogleLoginUrl(navigator.userAgent, requestSignUp);
    if (nativeUrl) {
      window.location.assign(nativeUrl);
      return;
    }
    const started = beginSubmission();
    if (!started) return;
    const controller = startRequestBoundary(started.requestId);
    try {
      const result = await withAuthRequestBoundary(authClient.signIn.social({
        provider: providerId,
        callbackURL: "/",
        errorCallbackURL: "/",
        requestSignUp,
      }, { signal: controller.signal }), controller);
      // A successful call navigates away; only a refusal returns here.
      if (result.error) {
        transition(authProviderErrorEvent(
          started.requestId,
          result.error,
          socialSignInErrorText(result.error.code ?? null) || result.error.message || "登录未完成，请重试。",
        ));
      }
    } catch (error) {
      transition(authExceptionEvent(started.requestId, error));
    } finally {
      clearRequestBoundary(started.requestId);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const started = beginSubmission();
    if (!started) return;
    const requestId = started.requestId;
    const requestMode = started.mode;
    const normalizedEmail = email.trim();
    const controller = startRequestBoundary(requestId);
    try {
      if (requestMode === "forgot") {
        const result = await withAuthRequestBoundary(authClient.requestPasswordReset({
          email: normalizedEmail,
          redirectTo: `${window.location.origin}/reset-password`,
        }, { signal: controller.signal }), controller);
        if (result.error) {
          transition(authServiceErrorEvent(requestId, result.error, normalizedEmail));
          return;
        }
        transition({
          type: "email-sent",
          requestId,
          message: "如果这个邮箱已注册，请留意稍后收到的重置邮件。",
        });
        return;
      }

      if (requestMode === "sign-up") {
        const result = await withAuthRequestBoundary(authClient.signUp.email({
          name: name.trim(),
          email: normalizedEmail,
          password,
          callbackURL: verificationCallbackURL,
        }, { signal: controller.signal }), controller);
        if (result.error) {
          transition(authServiceErrorEvent(requestId, result.error, normalizedEmail));
          return;
        }
        transition({ type: "email-sent", requestId, message: "验证邮件已发送。完成邮箱验证后即可进入。" });
        return;
      }

      const result = await withAuthRequestBoundary(authClient.signIn.email({
        email: normalizedEmail,
        password,
        callbackURL: verificationCallbackURL,
      }, { signal: controller.signal }), controller);
      if (result.error) {
        transition(authServiceErrorEvent(requestId, result.error, normalizedEmail));
        return;
      }
      const authenticated = transition({ type: "authenticated", requestId });
      if (authenticated.status === "authenticated" && authenticated.requestId === requestId) onAuthenticated();
    } catch (error) {
      transition(authExceptionEvent(requestId, error));
    } finally {
      clearRequestBoundary(requestId);
    }
  }

  async function resendVerification() {
    const verificationEmail = formStateRef.current.verificationEmail;
    if (!verificationEmail) return;
    const started = beginSubmission();
    if (!started) return;
    const controller = startRequestBoundary(started.requestId);
    try {
      const result = await withAuthRequestBoundary(authClient.sendVerificationEmail({
        email: verificationEmail,
        callbackURL: verificationCallbackURL,
      }, { signal: controller.signal }), controller);
      if (result.error) {
        transition(authServiceErrorEvent(started.requestId, result.error, verificationEmail));
        return;
      }
      transition({ type: "email-sent", requestId: started.requestId, message: "验证邮件已重新发送，请留意收件箱。" });
    } catch (error) {
      transition(authExceptionEvent(started.requestId, error));
    } finally {
      clearRequestBoundary(started.requestId);
    }
  }

  return (
    <main
      className="auth-gate"
      onPointerDown={() => setIntroSkipped(true)}
      onFocusCapture={() => setIntroSkipped(true)}
    >
      <LoginV3Scene handoff={handoff} forceReady={presentationReady} lightweight={lightweightScene} />
      <div className="auth-v3-brand">
        <StartripsWordmark size={30} />
      </div>
      <div className={`auth-starlight-intro${presentationReady ? " is-ready" : ""}`} aria-hidden="true">
        <StartripsWordmark size={96} intro={!presentationReady} />
        <p>向着星光，慢慢出发。</p>
        <small>同一片星空，下一段故事。</small>
      </div>
      <section
        className={`auth-card auth-card--login-v3 is-${mode}${handoff ? " is-handoff" : ""}${presentationReady ? " is-ready" : ""}`}
        aria-labelledby="auth-title"
        aria-busy={pending}
      >
        <h1 id="auth-title">
          {mode === "sign-in" ? "进入你们的星轨" : mode === "sign-up" ? "创建私人入口" : "重置密码"}
        </h1>
        <p className="auth-copy">{mode === "sign-up"
          ? "一个账号只创建一份私人图谱，最多邀请另一位共同编辑。"
          : "把走过的路、沿途的照片与故事，留在你们的私人图谱里。"}</p>

        <form onSubmit={submit}>
          {mode === "sign-up" ? (
            <label>
              <span>你的名字</span>
              <input required maxLength={80} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} />
            </label>
          ) : null}
          <label>
            <span>邮箱</span>
            <input ref={emailInputRef} id="auth-email" required type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} inputMode="email" aria-invalid={formState.status === "validation-error" || undefined} aria-describedby={message ? "auth-form-message" : undefined} value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          {mode !== "forgot" ? (
            <div className="auth-password-field">
              <label>
                <span>密码</span>
                <input required minLength={10} maxLength={128} type={passwordVisible ? "text" : "password"} autoComplete={mode === "sign-up" ? "new-password" : "current-password"} value={password} onChange={(event) => setPassword(event.target.value)} />
              </label>
              <button
                className="auth-password-toggle"
                type="button"
                aria-pressed={passwordVisible}
                aria-label={passwordVisible ? "隐藏密码" : "显示密码"}
                onClick={() => setPasswordVisible((visible) => !visible)}
              >
                {passwordVisible ? "隐藏" : "显示"}
              </button>
            </div>
          ) : null}
          <button
            className="auth-primary"
            type={pending ? "button" : "submit"}
            onClick={pending ? cancelPendingRequest : undefined}
          >
            {pending ? <StartripsJourneyCue state="waiting" size={26} /> : null}
            {pending ? "取消等待" : mode === "sign-in" ? "登录" : mode === "sign-up" ? "注册并验证邮箱" : "发送重置链接"}
          </button>
        </form>

        {mode !== "forgot" && signInProviders.includes("google") ? (
          <div className="auth-providers">
            <button
              type="button"
              disabled={pending}
              onClick={() => void signInWithProvider("google", mode === "sign-up")}
            >
              {mode === "sign-up" ? "使用 Google 注册" : "使用 Google 登录"}
            </button>
          </div>
        ) : null}

        {message ? (
          <p
            id="auth-form-message"
            className={`auth-message is-${messageTone}`}
            role={messageTone === "error" ? "alert" : "status"}
          >
            {message}
          </p>
        ) : null}
        {formState.verificationEmail && formState.status !== "email-sent" ? (
          <div className="auth-switches" aria-label="邮箱验证恢复">
            <button type="button" disabled={pending} onClick={() => void resendVerification()}>
              {pending ? "正在发送验证邮件…" : "重新发送验证邮件"}
            </button>
          </div>
        ) : null}
        <div className="auth-switches" aria-label="切换登录方式">
          <button
            type="button"
            disabled={pending}
            onClick={() => changeMode(mode === "sign-up" ? "sign-in" : "sign-up")}
          >
            {mode === "sign-up" ? "已有账号，去登录" : "没有账号，先注册"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => changeMode(mode === "forgot" ? "sign-in" : "forgot")}
          >
            {mode === "forgot" ? "返回登录" : "忘记密码"}
          </button>
        </div>
      </section>
    </main>
  );
}

const RESET_PASSWORD_MESSAGES: Record<Exclude<PasswordResetOutcome, "invalid-link">, string> = {
  success: "密码已更新，旧登录已失效。请返回登录。",
  "password-too-short": "新密码太短，请输入至少 10 个字符。",
  "password-too-long": "新密码太长，请输入不超过 128 个字符。",
  "connection-lost": "连接中断，无法确认密码是否已更新。请先尝试用新密码登录；若无法登录，可重试或重新申请链接。",
  unconfirmed: "无法确认密码是否已更新。请先尝试用新密码登录；若无法登录，可重试或重新申请链接。",
};

function ResetPassword() {
  const search = new URLSearchParams(window.location.search);
  const token = search.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [outcome, setOutcome] = useState<PasswordResetOutcome | null>(null);
  const [hadUnknownResult, setHadUnknownResult] = useState(false);
  const [pending, setPending] = useState(false);
  const resetAttempt = useRef(0);
  const resetPending = useRef(false);
  const resetInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { resetAttempt.current++; }, []);

  // Better Auth answers malformed, expired and already-used links with the
  // same INVALID_TOKEN code. Only the server knows which happened.
  const invalidLink = !token || outcome === "invalid-link";
  const message = !token
    ? search.get("error") === "INVALID_TOKEN"
      ? passwordLinkSurfaceText("password-link-expired")
      : "重置链接缺少必要信息，请重新申请链接。"
    : outcome === "invalid-link"
      ? hadUnknownResult
        ? "这个链接已失效，前一次提交结果仍未确认。请先用前一次提交的密码尝试登录；若无法登录，请重新申请链接。"
        : passwordLinkSurfaceText("password-link-expired")
      : outcome ? RESET_PASSWORD_MESSAGES[outcome] : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token || resetPending.current) return;
    const attempt = ++resetAttempt.current;
    resetPending.current = true;
    setPending(true);
    setOutcome(null);
    // A stalled request has an unknown result. Ignore any response after
    // timeout, cancellation, retry or unmount.
    const deadline = window.setTimeout(() => {
      if (resetAttempt.current !== attempt) return;
      resetAttempt.current++;
      resetPending.current = false;
      setPending(false);
      setHadUnknownResult(true);
      setOutcome("unconfirmed");
    }, 15_000);
    try {
      const result = await authClient.resetPassword({ token, newPassword: password });
      if (resetAttempt.current === attempt) {
        const next = resolvePasswordResetOutcome({
          kind: "response",
          data: result.data,
          error: result.error,
        });
        if (next === "unconfirmed") setHadUnknownResult(true);
        setOutcome(next);
      }
    } catch {
      if (resetAttempt.current === attempt) {
        setHadUnknownResult(true);
        setOutcome(resolvePasswordResetOutcome({ kind: "exception" }));
      }
    } finally {
      window.clearTimeout(deadline);
      if (resetAttempt.current === attempt) {
        resetPending.current = false;
        setPending(false);
      }
    }
  }

  return (
    <main className="auth-gate">
      <section className="auth-card" aria-busy={pending}>
        <StartripsWordmark size={38} />
        <h1>设置新密码</h1>
        {!invalidLink && outcome !== "success" ? (
          <form onSubmit={submit}>
            <label>
              <span>新密码</span>
              <input ref={resetInput} required minLength={10} maxLength={128} type="password" autoComplete="new-password" value={password} disabled={pending} onChange={(event) => setPassword(event.target.value)} />
            </label>
            <button className="auth-primary" type="submit" disabled={pending}>{pending ? "请稍候…" : "更新密码"}</button>
            {pending ? <button className="auth-link" type="button" onClick={() => {
              resetAttempt.current++;
              resetPending.current = false;
              setPending(false);
              setHadUnknownResult(true);
              setOutcome("unconfirmed");
              window.requestAnimationFrame(() => resetInput.current?.focus());
            }}>取消等待</button> : null}
          </form>
        ) : null}
        {message ? <p className="auth-message" role={outcome === "success" ? "status" : "alert"}>{message}</p> : null}
        {invalidLink || outcome === "connection-lost" || outcome === "unconfirmed"
          ? <a className="auth-link" href={`/?${EXPIRED_PASSWORD_LINK_QUERY}`}>重新申请重置链接</a>
          : null}
        <a className="auth-link" href="/">返回登录</a>
      </section>
    </main>
  );
}

function InvitationGate({ invitationId, onAccepted }: { invitationId: string; onAccepted: () => void }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function accept() {
    setPending(true);
    setMessage("");
    const result = await authClient.organization.acceptInvitation({ invitationId });
    if (result.error || !result.data) {
      setMessage(result.error?.message || "邀请已失效");
      setPending(false);
      return;
    }
    const activated = await authClient.organization.setActive({
      organizationId: result.data.invitation.organizationId,
    });
    if (activated.error) {
      setMessage(activated.error.message || "已经加入，但暂时无法切换到这份图谱");
      setPending(false);
      return;
    }
    window.history.replaceState({}, "", "/");
    setPending(false);
    onAccepted();
  }

  return (
    <main className="auth-gate">
      <section className="auth-card">
        <StartripsWordmark size={38} />
        <h1>加入共同图谱</h1>
        <p className="auth-copy">接受后，你将成为这份私人图谱的第二位成员。</p>
        <button className="auth-primary" type="button" disabled={pending} onClick={accept}>{pending ? "正在加入…" : "接受邀请"}</button>
        {message ? <p className="auth-message" role="alert">{message}</p> : null}
      </section>
    </main>
  );
}

/**
 * #346: the account-surface password panel.
 *
 * Every field is uncontrolled on purpose. A controlled input would put the
 * password itself in React state, where it outlives the submit and lands in
 * any component state snapshot; here the value exists only inside the submit
 * handler and the form is reset as soon as the server answers. The grant never
 * reaches this component at all — `submitAccountPasswordChange` claims and
 * spends it inside one call.
 *
 * The credential-less branch offers a set-password LINK rather than an
 * enrollment form. The server's enrollment route needs a recent-control
 * proof, and password re-verification — the only issuer #345 shipped — is
 * exactly what an Account without a password cannot produce; per the owner's
 * 2026-09-21 decision on #346 the verified-email link carries that proof
 * instead. Offering a form that could not be submitted would be the
 * untruthful-degradation failure.
 */
// #349: one place names a provider, so the gate button, the method list and
// every outcome sentence agree.
const PROVIDER_LABELS: Record<string, string> = { google: "Google", apple: "Apple", credential: "邮箱密码" };

function providerLabel(providerId: string): string {
  return PROVIDER_LABELS[providerId] ?? providerId;
}

function AccountIdentityPanel({ pendingReturn, onReturnConsumed, className }: {
  pendingReturn: ProviderBindReturn | null;
  onReturnConsumed: () => void;
  className?: string;
}) {
  const [list, setList] = useState<AccountIdentityList | null>(null);
  const [action, setAction] = useState<{ kind: "bind"; providerId: string } | { kind: "unlink"; id: string } | null>(null);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"error" | "success">("error");

  function refuse(error: unknown) {
    setTone("error");
    setMessage(error instanceof AccountIdentityRefusal
      ? accountIdentityRefusalText(error.code)
      : "操作未完成，请稍后再试。");
  }

  async function reload() {
    try {
      setList(await loadAccountIdentities());
    } catch (error) {
      refuse(error);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  // The bind callback handed the browser back with a proof in the fragment.
  // It is spent once, here, and the caller has already cleared it from the URL.
  useEffect(() => {
    if (!pendingReturn) return;
    onReturnConsumed();
    setPending(true);
    void finishProviderBind(pendingReturn)
      .then(async (outcome) => {
        setTone("success");
        setMessage(outcome.alreadyLinked
          ? `${providerLabel(outcome.providerId)} 已经绑定过了。`
          : `${providerLabel(outcome.providerId)} 已绑定到这个账户。`);
        await reload();
      })
      .catch(refuse)
      .finally(() => setPending(false));
  }, [pendingReturn]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    setPending(true);
    setMessage("");
    const secret = password;
    setPassword("");
    try {
      if (action.kind === "bind") {
        const returnPath = `${window.location.pathname}${window.location.search}` || "/";
        const authorizationUrl = await beginProviderBind({
          providerId: action.providerId,
          password: secret,
          returnPath,
        });
        window.location.assign(authorizationUrl);
        return;
      }
      await unlinkProviderIdentity({ accountRecordId: action.id, password: secret });
      setAction(null);
      setTone("success");
      setMessage("该登录方式已解绑。");
      await reload();
    } catch (error) {
      refuse(error);
    } finally {
      setPending(false);
    }
  }

  const bindable = list ? bindableProviders(list) : [];
  return (
    <div className={className ?? "account-identity-panel"}>
      {list === null ? <p>正在读取登录方式…</p> : (
        <ul className="account-identity-panel__methods">
          {list.methods.map((method) => (
            <li key={method.id}>
              <span>{providerLabel(method.providerId)}</span>
              <small>{method.emailHint ?? "—"}{method.usable ? "" : " · 暂不可用"}</small>
              {method.canUnlink ? (
                <button type="button" disabled={pending} onClick={() => { setMessage(""); setAction({ kind: "unlink", id: method.id }); }}>解绑</button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {bindable.map((providerId) => (
        <button key={providerId} type="button" disabled={pending} onClick={() => { setMessage(""); setAction({ kind: "bind", providerId }); }}>
          绑定 {providerLabel(providerId)}
        </button>
      ))}
      {action ? (
        <form onSubmit={submit}>
          <label>
            <span>当前密码</span>
            <input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button className="auth-primary" type="submit" disabled={pending}>
            {pending ? "请稍候…" : action.kind === "bind" ? "继续绑定" : "确认解绑"}
          </button>
          <button type="button" disabled={pending} onClick={() => { setAction(null); setPassword(""); }}>取消</button>
        </form>
      ) : null}
      {message ? <p className={`auth-message is-${tone}`} role={tone === "error" ? "alert" : "status"}>{message}</p> : null}
    </div>
  );
}

function AccountPasswordPanel({ state, surface, onSurface, email, className }: {
  state: AccountPasswordState | null;
  surface: AccountSurface;
  onSurface: (next: AccountSurface) => void;
  email: string;
  className?: string;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"error" | "success">("error");

  async function sendSetPasswordLink() {
    setPending(true);
    setMessage("");
    const result = await requestSetPasswordLink(
      { email, redirectTo: `${window.location.origin}/reset-password` },
      (input) => authClient.requestPasswordReset(input),
    );
    setPending(false);
    onSurface(nextPasswordLinkSurface(surface, result.outcome));
  }

  async function submitChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setPending(true);
    setMessage("");
    try {
      const result = await submitAccountPasswordChange({
        currentPassword: String(fields.get("currentPassword") ?? ""),
        newPassword: String(fields.get("newPassword") ?? ""),
      }, { refreshSession: () => authClient.getSession() });
      form.reset();
      setTone("success");
      setMessage(result.revokedOtherSessions > 0
        ? `密码已更新，其他 ${result.revokedOtherSessions} 处登录已退出。`
        : "密码已更新，当前登录继续有效。");
    } catch (error) {
      setTone("error");
      setMessage(error instanceof AccountPasswordRefusal
        ? accountPasswordRefusalText(error.code)
        : "操作未完成，请稍后再试。");
    } finally {
      setPending(false);
    }
  }

  const notice = message
    ? <p className="auth-message" role={tone === "error" ? "alert" : "status"}>{message}</p>
    : null;

  if (!state) return <p className="auth-message" role="status">正在读取账户登录方式…</p>;

  if (state.kind === "send-link") {
    const sendable = surface !== "password-link-offered";
    return (
      <div className={className}>
        <p className="auth-copy" role="status">{passwordLinkSurfaceText(surface)}</p>
        <button type="button" className="st-btn st-btn--primary" disabled={pending} onClick={() => void sendSetPasswordLink()}>
          {pending ? "发送中…" : sendable ? "重新发送设置链接" : "发送设置链接"}
        </button>
        {notice}
      </div>
    );
  }

  if (state.kind === "recover") {
    return (
      <div className={className}>
        <p className="auth-copy" role="status">
          {state.reason === "email-missing"
            ? "这个账户还没有可用于恢复的邮箱，请先补充并验证邮箱，然后再设置密码。"
            : "账户邮箱尚未验证，请先完成邮箱验证，然后再设置密码。"}
        </p>
        {notice}
      </div>
    );
  }

  return (
    <form className={className} onSubmit={submitChange}>
      <label><span>当前密码</span><input required name="currentPassword" type="password" autoComplete="current-password" maxLength={128} /></label>
      <label><span>新密码</span><input required name="newPassword" type="password" autoComplete="new-password" minLength={10} maxLength={128} /></label>
      <button type="submit" disabled={pending}>{pending ? "更新中…" : "更新密码"}</button>
      {notice}
    </form>
  );
}

function AccountEmailChangePanel({
  surface,
  onSurface,
  currentEmail,
  className,
}: {
  surface: AccountSurface;
  onSurface: (next: AccountSurface) => void;
  currentEmail: string;
  className?: string;
}) {
  const [change, setChange] = useState<AccountEmailChangeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusKnown, setStatusKnown] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    void loadAccountEmailChange()
      .then((next) => {
        if (cancelled) return;
        setChange(next);
        setStatusKnown(true);
        onSurface(accountEmailChangeSurface(next));
        setMessage("");
      })
      .catch((error) => {
        if (!cancelled) setMessage(error instanceof AccountEmailChangeRefusal
          ? accountEmailChangeRefusalText(error.code)
          : "无法读取邮箱换绑状态，请稍后再试。");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const newEmail = String(values.get("newEmail") ?? "");
    const oldAddressAvailable = values.get("oldAddressAvailable") === "yes";
    const currentPassword = String(values.get("currentPassword") ?? "");
    setPending(true);
    setMessage("");
    try {
      const next = await startAccountEmailChange({
        newEmail,
        reverification: { kind: "password", password: currentPassword },
        oldAddressAvailable,
      });
      form.reset();
      setChange(next);
      onSurface(accountEmailChangeSurface(next));
      setMessage("验证邮件已分别发送到当前邮箱和新邮箱。");
    } catch (error) {
      if (error instanceof AccountEmailChangeRefusal) {
        onSurface(accountEmailChangeRefusalSurface(error.code));
        setMessage(accountEmailChangeRefusalText(error.code));
      } else {
        setMessage("邮箱换绑未完成，请稍后再试。");
      }
    } finally {
      setPending(false);
    }
  }

  async function cancel() {
    setPending(true);
    setMessage("");
    try {
      const next = await cancelAccountEmailChange();
      setChange(next);
      onSurface(accountEmailChangeSurface(next));
      setMessage("邮箱换绑已取消，当前邮箱保持不变。");
    } catch (error) {
      setMessage(error instanceof AccountEmailChangeRefusal
        ? accountEmailChangeRefusalText(error.code)
        : "无法取消邮箱换绑，请稍后再试。");
    } finally {
      setPending(false);
    }
  }

  if (loading) return <p className="auth-message" role="status">正在读取邮箱换绑状态…</p>;

  const livePending = change?.status === "pending";
  const statusCopy = surface === "email-change-recovery-required"
    ? "当前邮箱已无法使用，需要先完成受控账户恢复；这里不会跳过旧邮箱控制权验证。"
    : surface === "email-change-delivery-failed"
      ? "上一轮验证邮件未能完整送达，交易已经取消，可以重新发起。"
      : surface === "email-change-conflicted"
        ? "这次换绑已失效或发生冲突，当前邮箱没有被提前修改。"
        : surface === "email-change-cancelled"
          ? "这次换绑已经取消，当前邮箱保持不变。"
          : surface === "email-change-completed"
            ? "邮箱换绑已完成。旧会话已失效，请使用新邮箱重新登录。"
            : "";

  return (
    <div className={className ?? "account-email-change-panel"}>
      {statusCopy ? <p className="auth-copy" role="status">{statusCopy}</p> : null}
      {livePending ? (
        <>
          <p className="auth-copy">{change.currentEmail} → {change.proposedEmail}</p>
          <p className="auth-copy">
            当前邮箱：{change.oldConfirmedAt ? "已确认" : "待确认"} · 新邮箱：{change.newVerifiedAt ? "已验证" : "待验证"}
          </p>
          <button type="button" disabled={pending} onClick={() => void cancel()}>
            {pending ? "处理中…" : "取消换绑"}
          </button>
        </>
      ) : canStartAccountEmailChange(change, statusKnown) ? (
        <form onSubmit={start}>
          <label><span>当前邮箱</span><input type="email" value={currentEmail} readOnly aria-readonly="true" /></label>
          <label><span>新邮箱</span><input required name="newEmail" type="email" autoComplete="email" inputMode="email" /></label>
          <label><span>当前密码</span><input required name="currentPassword" type="password" autoComplete="current-password" /></label>
          <label><input name="oldAddressAvailable" type="checkbox" value="yes" defaultChecked /><span>我仍可访问当前邮箱</span></label>
          <button type="submit" disabled={pending}>{pending ? "发送中…" : "发送双邮箱验证"}</button>
        </form>
      ) : null}
      {message ? <p className="auth-message" role="status">{message}</p> : null}
    </div>
  );
}

function AccountEmailChangeLinkPage({
  authenticated,
  refreshSession,
}: {
  authenticated: boolean;
  refreshSession: () => Promise<unknown>;
}) {
  const started = useRef(false);
  const [retryRevision, setRetryRevision] = useState(0);
  const [retryable, setRetryable] = useState(false);
  const [state, setState] = useState<"working" | "accepted" | "completed" | "error" | "signed-out">(
    authenticated ? "working" : "signed-out",
  );
  const [message, setMessage] = useState(
    authenticated ? "正在确认邮箱控制权…" : "请在发起邮箱换绑时的同一登录会话中打开此链接。",
  );

  useEffect(() => {
    if (started.current || !authenticated) return;
    const proof = readAccountEmailChangeProof(window.location.hash);
    if (!proof) {
      setRetryable(false);
      setState("error");
      setMessage("邮箱确认链接无效或缺少必要信息。");
      return;
    }
    started.current = true;
    setRetryable(false);
    setState("working");
    setMessage("正在确认邮箱控制权…");
    void consumeAccountEmailChangeProof(proof, { refreshSession })
      .then((result) => {
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname + window.location.search,
        );
        if (result.completed) {
          setState("completed");
          setMessage("邮箱换绑已完成。旧会话已经退出，请使用新邮箱重新登录。");
          return;
        }
        setState("accepted");
        setMessage(proof.stage === "old"
          ? "当前邮箱已确认，仍需完成新邮箱验证。"
          : "新邮箱已验证，仍需完成当前邮箱确认。");
      })
      .catch((error) => {
        const mayRetry = isRetryableAccountEmailChangeProofError(error);
        setRetryable(mayRetry);
        if (!mayRetry) {
          window.history.replaceState(
            window.history.state,
            "",
            window.location.pathname + window.location.search,
          );
        }
        setState("error");
        setMessage(error instanceof AccountEmailChangeRefusal
          ? accountEmailChangeRefusalText(error.code)
          : "邮箱确认未完成，请稍后再试。");
      });
  }, [authenticated, refreshSession, retryRevision]);

  return (
    <main className="auth-gate">
      <section className="auth-card" aria-busy={state === "working"}>
        <StartripsWordmark size={38} />
        <h1>确认邮箱换绑</h1>
        <p className="auth-copy" role={state === "error" ? "alert" : "status"}>{message}</p>
        {state === "error" && retryable ? (
          <button
            className="auth-primary"
            type="button"
            onClick={() => {
              started.current = false;
              setRetryRevision((revision) => revision + 1);
            }}
          >重试确认</button>
        ) : null}
        {state === "completed" || state === "signed-out"
          ? <button className="auth-primary" type="button" onClick={() => window.location.assign("/")}>返回登录</button>
          : null}
      </section>
    </main>
  );
}

type WorkspaceSurface = "chooser" | "workspace";

function WorkspaceGate({ children, activeOrganizationId, userName, userEmail, onReady, cinematicActive = false }: {
  children: ReactNode;
  activeOrganizationId?: string;
  userName: string;
  userEmail: string;
  onReady?: (surface: WorkspaceSurface) => void;
  cinematicActive?: boolean;
}) {
  const [gate, setGate] = useState<GateState>({ kind: "loading" });
  const [selectedActiveId, setSelectedActiveId] = useState(activeOrganizationId);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [atlasName, setAtlasName] = useState("");
  const [dedication, setDedication] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [editAtlasOpen, setEditAtlasOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDedication, setEditDedication] = useState("");
  const [dockOpen, setDockOpen] = useState(false);
  const [accountSurface, setAccountSurface] = useState<AccountSurface>(null);
  // #346: which password offer this Account is eligible for, as the server
  // answers it. Null until the identity list has been read; nothing about the
  // password itself is ever held here.
  const [passwordState, setPasswordState] = useState<AccountPasswordState | null>(null);
  const [passwordEmail, setPasswordEmail] = useState("");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [emailChangeOpen, setEmailChangeOpen] = useState(false);
  const [emailChangeSurface, setEmailChangeSurface] = useState<AccountSurface>("email-change");
  // The password flow's own surface, shared by the desktop dock and the mobile
  // sheet so the link flow reports sent / expired / failed in one vocabulary.
  const [passwordSurface, setPasswordSurface] = useState<AccountSurface>(null);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [bindReturn, setBindReturn] = useState<ProviderBindReturn | null>(null);
  const [mobileAccountHost, setMobileAccountHost] = useState<HTMLElement | null>(null);
  const isMobileV2 = useCompactMobileLayout();
  // #332: the account menu is where a person changes the Earth experience.
  // The value itself is held above this gate, so switching Atlas - which
  // remounts this component - neither re-reads nor resets a personal choice.
  const earthExperience = useEarthExperiencePreference();
  const toggleEarthExperience = async () => {
    const next = nextEarthExperience(earthExperience.policy);
    setMessage("");
    const persisted = await earthExperience.setPreference(next);
    // A write that did not land says so. Nothing here claims persistence the
    // server never confirmed, and the effective policy stays on the last value
    // that actually reached storage.
    setMessage(persisted
      ? `地球呈现已保存为${next === "particle-only" ? "仅粒子" : "默认"}。`
      : "地球呈现未能保存，选择未生效。");
  };
  // #200 phase D: the owner product mode. Built here rather than at module
  // scope so that entering shared mode — where this component never renders —
  // constructs no owner mutation client at all.
  const ownerRole = gate.kind === "ready" ? gate.role : "";
  const qaOwnerPrivateReadsDisabled = import.meta.env.DEV
    && Boolean(new URLSearchParams(window.location.search).get("qaState"));
  const ownerView = useMemo(() => {
    const view = createOwnerAtlasView({
      canDeleteJourney: ownerRole.split(",").includes("owner"),
    });
    return qaOwnerPrivateReadsDisabled
      ? { ...view, readRecordedTrackGeometry: null }
      : view;
  }, [ownerRole, qaOwnerPrivateReadsDisabled]);
  const accountSheetOpen = isMobileV2 && accountSurface !== null;
  const accountFormOpen = isAccountFormSurface(accountSurface);
  const accountSheetFocusActive = shouldActivateAccountSheetFocus(accountSheetOpen, gate.kind === "ready");
  const accountSheetRef = useModalFocus<HTMLElement>(
    () => setAccountSurface((surface) => previousAccountSurface(surface)),
    accountSheetFocusActive,
  );

  useMobileSurfaceHistory(
    accountSheetOpen,
    "account-sheet",
    () => setAccountSurface(null),
  );
  useMobileSurfaceHistory(
    isMobileV2 && accountFormOpen,
    "account-form",
    () => setAccountSurface("menu"),
  );

  // The password surface lives in two hosts. Moving it in one place keeps the
  // mobile sheet's drill header and the dock panel on the same state, and the
  // guard means an outcome cannot pull an unrelated surface into this flow.
  const applyPasswordSurface = (next: AccountSurface) => {
    setPasswordSurface(next);
    setAccountSurface((current) => isAccountPasswordSurface(current) ? next : current);
  };
  const applyEmailChangeSurface = (next: AccountSurface) => {
    setEmailChangeSurface(next);
    setAccountSurface((current) => isAccountEmailChangeSurface(current) ? next : current);
  };
  const openAccountEmailChange = () => {
    setInviteOpen(false);
    setEditAtlasOpen(false);
    setPasswordOpen(false);
    setIdentityOpen(false);
    setEmailChangeSurface("email-change");
    setEmailChangeOpen(true);
    setMessage("");
    if (isMobileV2) setAccountSurface("email-change");
  };
  // #346: the entry point reads the authoritative identity list before it
  // decides what to render, so a credential-less Account is never shown a
  // "current password" field and a credential-holding one is never offered
  // the set-password link. A read that fails says so instead of guessing.
  const openAccountPassword = async (initial: AccountSurface = null) => {
    setInviteOpen(false);
    setEditAtlasOpen(false);
    setIdentityOpen(false);
    setEmailChangeOpen(false);
    setPasswordState(null);
    // The surface is cleared with the state it belongs to: a read that fails,
    // or an Account whose identity list has changed, must not reopen on the
    // previous read's "link sent".
    setPasswordSurface(null);
    setPasswordOpen(true);
    setMessage("正在读取账户登录方式…");
    try {
      const [methods, session] = await Promise.all([
        loadAccountIdentityMethods(),
        authClient.getSession(),
      ]);
      const user = session.data?.user;
      const resolved = resolveAccountPasswordState(methods, {
        email: user?.email ?? null,
        emailVerified: Boolean(user?.emailVerified),
      });
      const surface: AccountSurface = resolved.kind === "change"
        ? "password-change"
        : initial ?? "password-link-offered";
      setPasswordEmail(user?.email ?? "");
      setPasswordState(resolved);
      setPasswordSurface(surface);
      setMessage("");
      if (isMobileV2) setAccountSurface(surface);
    } catch (error) {
      setPasswordOpen(false);
      setMessage(error instanceof AccountPasswordRefusal
        ? accountPasswordRefusalText(error.code)
        : "无法读取账户登录方式，请稍后再试。");
    }
  };

  // #349: the provider bind hands the browser back with its result in the URL
  // fragment. Consume it immediately and clear it, for the same reason the
  // expired-link marker below is consumed: a reload, a shared link or a
  // back-navigation must not replay the outcome -- and the fragment carries a
  // live single-use proof, so it must not stay in the address bar either.
  useEffect(() => {
    if (gate.kind !== "ready") return;
    const result = readProviderBindReturn(window.location.hash);
    if (!result) return;
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
    setIdentityOpen(true);
    if (isMobileV2) setAccountSurface("identity-links");
    if (shouldOpenDockForRevealedPanel(isMobileV2)) setDockOpen(true);
    setBindReturn(result);
  }, [gate.kind]);

  // Someone whose set-password link had already expired is handed back here by
  // the reset page. The marker is consumed from the URL immediately so a
  // reload or a shared link cannot re-open the expired state out of nowhere.
  useEffect(() => {
    if (gate.kind !== "ready") return;
    if (accountSurfaceFromLocationSearch(window.location.search) === null) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    void openAccountPassword("password-link-expired");
  }, [gate.kind]);

  useEffect(() => {
    setSelectedActiveId(activeOrganizationId);
  }, [activeOrganizationId]);

  useEffect(() => {
    if (!cinematicActive) return;
    setDockOpen(false);
    setAccountSurface(null);
  }, [cinematicActive]);

  useEffect(() => {
    if (isMobileV2) setDockOpen(false);
    else setAccountSurface(null);
  }, [isMobileV2]);

  // The open dock menu covers the detail map's zoom row, which renders in the
  // Atlas tree rather than here; this marker lets that row step out of input
  // while the menu owns its region (living-atlas.css).
  useEffect(() => {
    if (!dockOpen) return undefined;
    document.body.dataset.accountMenu = "open";
    return () => {
      delete document.body.dataset.accountMenu;
    };
  }, [dockOpen]);

  useEffect(() => {
    if (gate.kind !== "loading") onReady?.(gate.kind === "choose-organization" ? "chooser" : "workspace");
  }, [gate.kind, onReady]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setGate({ kind: "loading" });
      // The two reads are independent on the server, so the Atlas read starts
      // alongside the list whenever an active Organization is already known.
      // The list still decides first; see workspaceGate.ts.
      const earlyAtlas = canReadCurrentAtlasEarly(selectedActiveId) ? readCurrentAtlas() : null;
      const listed = await authClient.organization.list();
      if (cancelled) return;
      const listVerdict = gateFromOrganizationList(listed, selectedActiveId);
      if ("gate" in listVerdict) {
        setGate(listVerdict.gate);
        return;
      }
      const current = await (earlyAtlas ?? readCurrentAtlas());
      if (cancelled) return;
      const next = gateFromCurrentAtlas(listVerdict.active, current);
      if (next.kind === "bootstrap") setAtlasName(next.organization.name);
      setGate(next);
    }
    void load();
    return () => { cancelled = true; };
  }, [selectedActiveId, revision]);

  async function createOrganization(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    const name = atlasName.trim();
    const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "atlas";
    const result = await authClient.organization.create({
      name,
      slug: `${slugBase}-${crypto.randomUUID().slice(0, 8)}`,
    });
    if (result.error || !result.data) {
      setMessage(result.error?.message || "无法创建私人图谱");
      setPending(false);
      return;
    }
    const activated = await authClient.organization.setActive({ organizationId: result.data.id });
    if (activated.error) {
      setMessage(activated.error.message || "无法切换私人图谱");
      setPending(false);
      return;
    }
    setSelectedActiveId(result.data.id);
    const response = await fetch("/api/atlases/bootstrap", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: name, dedication }),
    });
    if (!response.ok) setMessage(await responseError(response));
    setPending(false);
    setRevision((value) => value + 1);
  }

  async function bootstrapAtlas(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    const response = await fetch("/api/atlases/bootstrap", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: atlasName.trim(), dedication }),
    });
    if (!response.ok) setMessage(await responseError(response));
    else setRevision((value) => value + 1);
    setPending(false);
  }

  async function selectOrganization(organizationId: string) {
    setPending(true);
    const result = await authClient.organization.setActive({ organizationId });
    if (result.error) setMessage(result.error.message || "无法切换私人图谱");
    else setSelectedActiveId(organizationId);
    setPending(false);
    setRevision((value) => value + 1);
  }

  async function invite(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    const result = await authClient.organization.inviteMember({
      email: inviteEmail.trim(),
      role: "member",
    });
    setPending(false);
    if (result.error) {
      setMessage(result.error.message || "无法发送邀请");
      return;
    }
    setInviteEmail("");
    setInviteOpen(false);
    if (isMobileV2) setAccountSurface("menu");
    setMessage("邀请邮件已发送。");
  }

  async function saveAtlas(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    const response = await fetch("/api/atlases/current", {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: editTitle.trim(), dedication: editDedication }),
    });
    if (!response.ok) {
      setMessage(await responseError(response));
    } else {
      setEditAtlasOpen(false);
      if (isMobileV2) setAccountSurface("menu");
      setMessage("图谱信息已更新。");
    }
    setPending(false);
    setRevision((value) => value + 1);
  }

  if (gate.kind === "loading") {
    return (
      <main className="auth-gate auth-gate--brand-loading" aria-busy="true">
        <StartripsBrandLoader message="正在打开私人图谱…" />
      </main>
    );
  }
  if (gate.kind === "error") {
    return <main className="auth-gate"><section className="auth-card"><h1>暂时无法进入</h1><p className="auth-message">{gate.message}</p><button className="auth-primary" type="button" onClick={() => setRevision((value) => value + 1)}>重试</button></section></main>;
  }
  if (gate.kind === "choose-organization") {
    return (
      <main className="auth-gate auth-gate--chooser">
        <LoginV3Scene forceReady />
        <div className="auth-starlight-intro auth-chooser-brand is-ready">
          <StartripsWordmark size={96} />
        </div>
        <section className="auth-chooser" aria-labelledby="auth-chooser-title" aria-busy={pending}>
          <h1 id="auth-chooser-title">选择一份图谱</h1>
          <div className="auth-choice-list">
            {gate.organizations.map((organization) => (
              <button
                type="button"
                disabled={pending}
                key={organization.id}
                onClick={() => selectOrganization(organization.id)}
              >
                <AtlasNeedle className="auth-choice-bearing" />
                <strong>{organization.name}</strong>
                <span>进入<IconArrowNarrowRight size={20} stroke={1.4} aria-hidden="true" /></span>
              </button>
            ))}
          </div>
          {message ? <p className="auth-message" role="alert">{message}</p> : null}
        </section>
      </main>
    );
  }
  if (gate.kind === "create-organization" || gate.kind === "bootstrap") {
    const isCreate = gate.kind === "create-organization";
    return (
      <main className="auth-gate"><section className="auth-card"><StartripsWordmark size={38} intro /><h1>{isCreate ? "命名你们的图谱" : "完成图谱初始化"}</h1><p className="auth-copy">它将与账号及另一位受邀成员严格隔离。</p><form onSubmit={isCreate ? createOrganization : bootstrapAtlas}><label><span>图谱名称</span><input required maxLength={80} value={atlasName} onChange={(event) => setAtlasName(event.target.value)} /></label><label><span>题词（可选）</span><textarea maxLength={240} rows={3} value={dedication} onChange={(event) => setDedication(event.target.value)} /></label><button className="auth-primary" type="submit" disabled={pending}>{pending ? "正在创建…" : "创建私人图谱"}</button></form>{message ? <p className="auth-message" role="alert">{message}</p> : null}</section></main>
    );
  }

  const isOwner = gate.role.split(",").includes("owner");
  const openMobileEdit = () => {
    setEditTitle(gate.atlas.title);
    setEditDedication(gate.atlas.dedication);
    setMessage("");
    setAccountSurface("edit");
  };
  const mobileAccountTrigger = isMobileV2 && mobileAccountHost && !cinematicActive
    ? createPortal(
      <button
        className="mobile-v2__account-trigger"
        type="button"
        aria-label="打开账户菜单"
        aria-expanded={accountSheetOpen}
        aria-controls="account-mobile-sheet"
        onClick={() => { setEmailChangeOpen(false); setAccountSurface((surface) => surface === null ? "menu" : null); }}
      >
        <IconUserCircle size={19} stroke={1.35} aria-hidden="true" />
      </button>,
      mobileAccountHost,
    )
    : null;

  return (
    <MobileAccountSlotContext.Provider value={setMobileAccountHost}>
      {mobileAccountTrigger}
      {shouldRenderStandaloneAccountDock(isMobileV2, mobileAccountHost !== null) ? (
        <aside
          className={`account-dock${dockOpen ? " is-open" : ""}${cinematicActive ? " is-cinematic-hidden" : ""}`}
          inert={cinematicActive || undefined}
          aria-hidden={cinematicActive || undefined}
        >
          <button
            className="account-dock__tab"
            type="button"
            aria-label={dockOpen ? "收起账户菜单" : "展开账户菜单"}
            aria-expanded={dockOpen}
            aria-controls="account-dock-panel"
            onClick={() => setDockOpen((value) => !value)}
          >
            <IconUserCircle size={19} stroke={1.35} aria-hidden="true" />
            <IconChevronDown className="account-dock__tab-chevron" size={14} stroke={1.35} aria-hidden="true" />
          </button>
          <div id="account-dock-panel" className="account-dock__panel">
            <header className="account-sheet__identity">
              <IconUserCircle size={24} stroke={1.2} aria-hidden="true" />
              <div><h2>{gate.atlas.title}</h2><span>{userName}</span></div>
            </header>
            {message ? <p className="account-sheet__message" role="status">{message}</p> : null}
            <div className="account-dock__actions">
              {isOwner ? <button type="button" onClick={() => { setEditAtlasOpen(false); setPasswordOpen(false); setEmailChangeOpen(false); setIdentityOpen(false); setInviteOpen((value) => !value); }}><span>邀请另一位</span></button> : null}
              <button type="button" onClick={() => { setInviteOpen(false); setPasswordOpen(false); setEmailChangeOpen(false); setIdentityOpen(false); setEditTitle(gate.atlas.title); setEditDedication(gate.atlas.dedication); setEditAtlasOpen((value) => !value); setMessage(""); }}><span>编辑图谱</span></button>
              <button type="button" onClick={() => { if (passwordOpen) { setPasswordOpen(false); setMessage(""); return; } void openAccountPassword(); }}><span>账户密码</span></button>
              <button type="button" onClick={() => { if (emailChangeOpen) { setEmailChangeOpen(false); setMessage(""); return; } openAccountEmailChange(); }}><span>修改邮箱</span></button>
              <button type="button" onClick={() => { setInviteOpen(false); setEditAtlasOpen(false); setPasswordOpen(false); setEmailChangeOpen(false); setMessage(""); setIdentityOpen((value) => !value); }}><span>登录方式</span></button>
              <EarthExperienceMenuEntry
                surface="dock"
                policy={earthExperience.policy}
                busy={earthExperienceEntryBusy(earthExperience)}
                onToggle={() => void toggleEarthExperience()}
              />
              <MediaPresentationMenuEntry surface="dock" visible={dockOpen} onConfirmed={() => setDockOpen(false)} />
              <MobileClassicViewMenuEntry surface="dock" />
              <button type="button" onClick={() => window.location.assign("/soc/")}>学习</button>
              <button type="button" onClick={() => void authClient.signOut().then(() => window.location.assign("/"))}>退出</button>
            </div>
            {inviteOpen ? (
              <form className="account-sheet__form" onSubmit={invite}>
                <label><span>对方邮箱</span><input required type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} /></label>
                <button type="submit" disabled={pending}>发送邀请</button>
              </form>
            ) : null}
            {editAtlasOpen ? (
              <form className="account-sheet__form" onSubmit={saveAtlas}>
                <label><span>图谱名称</span><input required maxLength={80} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} /></label>
                <label><span>题词（可选）</span><textarea rows={2} maxLength={240} value={editDedication} onChange={(event) => setEditDedication(event.target.value)} /></label>
                <button type="submit" disabled={pending}>{pending ? "保存中…" : "保存"}</button>
              </form>
            ) : null}
            {identityOpen ? <AccountIdentityPanel className="account-sheet__form" pendingReturn={bindReturn} onReturnConsumed={() => setBindReturn(null)} /> : null}
            {passwordOpen ? <AccountPasswordPanel state={passwordState} surface={passwordSurface} onSurface={applyPasswordSurface} email={passwordEmail} className="account-sheet__form" /> : null}
            {emailChangeOpen ? <AccountEmailChangePanel surface={emailChangeSurface} onSurface={applyEmailChangeSurface} currentEmail={userEmail} className="account-sheet__form" /> : null}
          </div>
        </aside>
      ) : null}
      {accountSheetOpen ? createPortal(
        <div className="account-sheet-layer">
          <button className="account-sheet__backdrop" type="button" tabIndex={-1} aria-label="关闭账户菜单" onClick={() => { setEmailChangeOpen(false); setAccountSurface(null); }} />
          <section ref={accountSheetRef} id="account-mobile-sheet" className="account-sheet" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="account-sheet-title">
            <button className="account-sheet__handle" type="button" aria-label="关闭账户菜单" onClick={() => { setEmailChangeOpen(false); setAccountSurface(null); }}><span aria-hidden="true" /></button>
            {accountSurface === "menu" ? (
              <>
                <header className="account-sheet__identity">
                  <IconUserCircle size={24} stroke={1.2} aria-hidden="true" />
                  <div><h2 id="account-sheet-title">{gate.atlas.title}</h2><span>{userName}</span></div>
                </header>
                {message ? <p className="account-sheet__message" role="status">{message}</p> : null}
                <div className="account-sheet__actions">
                  {isOwner ? <button type="button" onClick={() => { setMessage(""); setAccountSurface("invite"); }}><span>邀请另一位</span></button> : null}
                  <button type="button" onClick={openMobileEdit}><span>编辑图谱</span></button>
                  <button type="button" onClick={() => void openAccountPassword()}><span>账户密码</span></button>
                  <button type="button" onClick={openAccountEmailChange}><span>修改邮箱</span></button>
                  <button type="button" onClick={() => { setMessage(""); setAccountSurface("identity-links"); }}><span>登录方式</span></button>
                  <EarthExperienceMenuEntry
                    surface="sheet"
                    policy={earthExperience.policy}
                    busy={earthExperienceEntryBusy(earthExperience)}
                    onToggle={() => void toggleEarthExperience()}
                  />
                  <MediaPresentationMenuEntry surface="sheet" onConfirmed={() => setAccountSurface(null)} />
                  <MobileClassicViewMenuEntry surface="sheet" />
                  <button type="button" onClick={() => window.location.assign("/soc/")}><span>学习</span></button>
                  <button type="button" onClick={() => void authClient.signOut().then(() => window.location.assign("/"))}><span>退出</span></button>
                </div>
              </>
            ) : (
              <>
                <header className="account-sheet__drill-header">
                  <button type="button" onClick={() => { setEmailChangeOpen(false); setAccountSurface("menu"); }} aria-label="返回账户菜单">‹</button>
                  <h2 id="account-sheet-title">{accountSurfaceTitle(accountSurface)}</h2>
                </header>
                {message ? <p className="account-sheet__message" role="alert">{message}</p> : null}
                {accountSurface === "identity-links" ? (
                  <AccountIdentityPanel
                    className="account-sheet__form"
                    pendingReturn={bindReturn}
                    onReturnConsumed={() => setBindReturn(null)}
                  />
                ) : accountSurface === "invite" ? (
                  <form className="account-sheet__form" onSubmit={invite}>
                    <label><span>对方邮箱</span><input required type="email" inputMode="email" autoComplete="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} /></label>
                    <button type="submit" disabled={pending}>{pending ? "发送中…" : "发送邀请"}</button>
                  </form>
                ) : accountSurface === "edit" ? (
                  <form className="account-sheet__form" onSubmit={saveAtlas}>
                    <label><span>图谱名称</span><input required maxLength={80} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} /></label>
                    <label><span>题词（可选）</span><textarea rows={3} maxLength={240} value={editDedication} onChange={(event) => setEditDedication(event.target.value)} /></label>
                    <button type="submit" disabled={pending}>{pending ? "保存中…" : "保存"}</button>
                  </form>
                ) : isAccountEmailChangeSurface(accountSurface) ? (
                  <AccountEmailChangePanel surface={accountSurface} onSurface={applyEmailChangeSurface} currentEmail={userEmail} className="account-sheet__form" />
                ) : (
                  <AccountPasswordPanel state={passwordState} surface={accountSurface} onSurface={applyPasswordSurface} email={passwordEmail} className="account-sheet__form" />
                )}
              </>
            )}
          </section>
        </div>,
        document.body,
      ) : null}
      <AtlasViewProvider value={ownerView}>
        {children}
      </AtlasViewProvider>
    </MobileAccountSlotContext.Provider>
  );
}

export function AuthGateway({ children }: { children: ReactNode }) {
  const persistentEarth = usePersistentEarth();
  // #232's lane is the one fixture that DOES emulate the owner-private Home
  // surface, because the suggestion card is what it grades. It opts in
  // explicitly so every other lane keeps the truthful no-reader default.
  const qaHomeBaseSuggestion = import.meta.env.DEV
    && new URLSearchParams(window.location.search).get("qaHomeBaseSuggestion") === "1";
  const qaOwnerView = useMemo(() => ({
    ...(qaHomeBaseSuggestion ? createOwnerAtlasView() : {
      ...createOwnerAtlasView(),
      // Browser QA fixtures do not emulate the owner-private Home history API.
      // Keep the fixture truthful instead of issuing an unowned /api/home-bases
      // request that only produces a caught 500 and contaminates QA evidence.
      listHomeBasePeriods: null,
      listHomeBaseDismissals: null,
    }),
    // Generic browser fixtures do not emulate precise owner-private route
    // evidence. Dedicated recorded-track editor QA stubs its own API surface.
    readRecordedTrackGeometry: null,
  }), [qaHomeBaseSuggestion]);
  const session = authClient.useSession();
  const [revision, setRevision] = useState(0);
  const [cinematicActive, setCinematicActive] = useState(false);
  const [handoffActive, setHandoffActive] = useState(false);
  const [handoffRefreshPending, setHandoffRefreshPending] = useState(false);
  const [workspaceSurface, setWorkspaceSurface] = useState<WorkspaceSurface | null>(null);
  const workspaceReady = workspaceSurface !== null;
  const [handoffDone, setHandoffDone] = useState(false);
  const reduceMotion = useReducedMotionPreference();
  // An accepted invitation is a once-per-member brand node: the `full` clip
  // plays alongside the refetch and Atlas entry, never in front of them, and
  // fades as soon as the workspace is ready.
  const invitationSignature = useStartripsSignatureMoment();
  const releaseInvitationSignature = invitationSignature.release;
  useEffect(() => {
    if (workspaceReady) releaseInvitationSignature();
  }, [workspaceReady, releaseInvitationSignature]);
  const searchParams = new URLSearchParams(window.location.search);
  const qaState = searchParams.get("qaState");
  const qaPhase = searchParams.get("qaPhase");
  const qaLite = import.meta.env.DEV && searchParams.get("qaLite") === "1";
  const qaLogin = import.meta.env.DEV && qaState === "login-v3";
  const qaGateway = import.meta.env.DEV && (
    qaState === "login-gateway"
    || qaState === "atlas-gateway"
    || qaState === "globe-controls-gateway"
    || qaState === "final-acceptance"
  );
  const qaBypass = import.meta.env.DEV && Boolean(qaState) && !qaLogin && !qaGateway;

  useEffect(() => {
    if (qaBypass) return;
    if (qaLogin) {
      persistentEarth.setStage(qaPhase === "handoff" ? "handoff" : "login");
      return;
    }
    if (session.isPending) {
      persistentEarth.setStage("login");
      return;
    }
    if (window.location.pathname === "/account/email-change") {
      persistentEarth.setStage("login");
      return;
    }

    if (!session.data) {
      persistentEarth.setStage(handoffActive ? "handoff" : "login");
      return;
    }
    // A signed-in member can still be choosing an Atlas. Keep the same
    // offset login globe until a workspace actually takes the camera.
    if (workspaceSurface === "chooser" || (!workspaceSurface && !session.data.session.activeOrganizationId)) {
      persistentEarth.setStage("login");
      return;
    }
    persistentEarth.setStage(handoffActive && !handoffDone ? "handoff" : "atlas");
  }, [
    handoffActive,
    handoffDone,
    persistentEarth,
    qaBypass,
    qaLogin,
    qaPhase,
    workspaceSurface,
    session.data,
    session.isPending,
  ]);

  useEffect(() => {
    if (
      !handoffActive
      || handoffRefreshPending
      || session.isPending
      || session.isRefetching
    ) return;
    if (session.data && !session.error) return;

    // Sign-in can succeed while the session cookie/refetch still fails. In
    // that case restore an interactive Login V3 surface instead of leaving
    // the dissolved handoff card on screen indefinitely.
    setHandoffActive(false);
    setWorkspaceSurface(null);
    setHandoffDone(false);
  }, [
    handoffActive,
    handoffRefreshPending,
    session.data,
    session.error,
    session.isPending,
    session.isRefetching,
  ]);

  useEffect(() => {
    if (!handoffActive || !workspaceReady || handoffDone) return;
    const timeout = window.setTimeout(() => {
      setHandoffDone(true);
      // The visual handoff is one-shot. Clearing the active flag here also
      // guarantees a later logout/session loss renders a normal login form.
      setHandoffActive(false);
    }, reduceMotion ? 160 : 1080);
    return () => window.clearTimeout(timeout);
  }, [handoffActive, workspaceReady, handoffDone, reduceMotion]);

  if (qaLogin) {
    return (
      <AuthForm
        onAuthenticated={() => undefined}
        handoff={qaPhase === "handoff"}
        forceReady={qaPhase === "ready" || qaPhase === "handoff"}
        lightweightScene={qaLite}
      />
    );
  }

  if (qaBypass) {
    return (
      <AtlasViewProvider value={qaOwnerView}>
        {children}
      </AtlasViewProvider>
    );
  }

  if (window.location.pathname === "/reset-password") return <ResetPassword />;
  if (session.isPending) {
    return (
      <main className="auth-gate auth-gate--brand-loading" aria-busy="true">
        <StartripsBrandLoader message="正在验证私人入口…" />
      </main>
    );
  }

  if (window.location.pathname === "/account/email-change") {
    return (
      <AccountEmailChangeLinkPage
        authenticated={Boolean(session.data)}
        refreshSession={async () => { await session.refetch(); }}
      />
    );
  }

  if (!session.data) {
    return (
      <div className={`auth-continuity${handoffActive ? " is-handoff" : " is-login"}`}>
        <AuthForm
          key="login-continuity"
          handoff={handoffActive}
          forceReady={handoffActive || (qaGateway && qaPhase === "ready")}
          lightweightScene={qaGateway && qaLite}
          onAuthenticated={() => {
            setHandoffActive(true);
            setHandoffRefreshPending(true);
            setWorkspaceSurface(null);
            setHandoffDone(false);
            void session.refetch().finally(() => setHandoffRefreshPending(false));
          }}
        />
      </div>
    );
  }

  const invitationId = searchParams.get("id");
  if (window.location.pathname === "/accept-invitation" && invitationId) {
    return (
      <InvitationGate
        key={revision}
        invitationId={invitationId}
        onAccepted={() => {
          setWorkspaceSurface(null);
          invitationSignature.play();
          setRevision((value) => value + 1);
          void session.refetch();
        }}
      />
    );
  }

  const showHandoff = handoffActive && !handoffDone;
  return (
    <AtlasCinematicContext.Provider value={setCinematicActive}>
      <div className={`auth-continuity${showHandoff ? " is-handoff" : " is-released"}${cinematicActive ? " is-cinematic" : ""}${invitationSignature.phase !== "idle" ? " has-signature-moment" : ""}`}>
        <StartripsSignatureMoment
          phase={invitationSignature.phase}
          size={52}
          className="auth-continuity__signature"
          onEnd={invitationSignature.end}
        />
        {showHandoff ? (
        <AuthForm
          key="login-continuity"
          onAuthenticated={() => undefined}
          handoff
          forceReady
          lightweightScene={qaGateway && qaLite}
        />
      ) : null}
      <div key="atlas-workspace" className="auth-continuity__atlas">
        <WorkspaceGate
          key={`${session.data.user.id}-${session.data.session.activeOrganizationId ?? "none"}-${revision}`}
          activeOrganizationId={session.data.session.activeOrganizationId ?? undefined}
          userName={session.data.user.name}
          userEmail={session.data.user.email}
          onReady={setWorkspaceSurface}
          cinematicActive={cinematicActive}
        >
          {children}
        </WorkspaceGate>
      </div>
    </div>
    </AtlasCinematicContext.Provider>
  );

}
