<script setup>
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
} from "vue";
import { ElMessage } from "element-plus";
import {
  ArrowRight,
  Bell,
  ChatDotRound,
  CircleCheck,
  Connection,
  Loading,
  Lock,
  Menu,
  Promotion,
  Refresh,
  Timer,
  User,
} from "@element-plus/icons-vue";
import AppSidebar from "./components/AppSidebar.vue";
import LogTerminal from "./components/LogTerminal.vue";
import EventAvatar from "./components/EventAvatar.vue";
import EventMessageDetail from "./components/EventMessageDetail.vue";
import MessageFeed from "./components/MessageFeed.vue";
import ConnectionGuide from "./components/ConnectionGuide.vue";
import BotSettings from "./components/BotSettings.vue";
import ThemeSwitcher from "./components/ThemeSwitcher.vue";
import SystemUpdates from "./components/SystemUpdates.vue";
import { version as appVersion } from "../package.json";
import { eventPreviewSegments } from "./utils/event-media.js";
import { useDashboard } from "./composables/useDashboard.js";
import { canSendMessage, getAccountOnline, getGatewayPresentation } from "./utils/gateway.js";
import {
  errorMessage,
  eventActor,
  eventContext,
  eventKind,
  formatTime,
  relativeTime,
  sourceLabel,
} from "./utils/display.js";

const dashboard = useDashboard();
const {
  authenticated,
  initializing,
  bot,
  events,
  logs,
  streamStatus,
  stateConfirmed,
  sessionError,
  lastUpdated,
} = dashboard;
let sessionEpoch = 0;
const sessionIsCurrent = (epoch) => authenticated.value && epoch === sessionEpoch;
const viewInfo = {
  overview: {
    title: "工作台",
    eyebrow: "OVERVIEW",
    description: "查看登录机器人资料与网关运行状态。",
  },
  logs: {
    title: "运行日志",
    eyebrow: "TERMINAL",
    description: "实时查看 NapCat 传入内容与接口响应。",
  },
  settings: {
    title: "机器人设置",
    eyebrow: "BOT SETTINGS",
    description: "管理触发指令、回复白名单与模型供应商。",
  },
  setup: {
    title: "接入配置",
    eyebrow: "CONNECTION",
    description: "按照教程接入 NapCat，一键生成当前网关的连接配置。",
  },
  updates: {
    title: "系统更新",
    eyebrow: "SYSTEM UPDATES",
    description: "检测正式版本、更新 Docker 服务及管理自动更新。",
  },
};
const initialView = location.hash.slice(1);
const activeView = ref(
  Object.hasOwn(viewInfo, initialView) ? initialView : "overview",
);
if (initialView !== activeView.value) {
  history.replaceState(null, "", `#${activeView.value}`);
}
const currentView = computed(() => viewInfo[activeView.value]);
const menuOpen = ref(false);
const isMobile = ref(window.innerWidth < 761);
const clock = ref(Date.now());
let clockTimer;
const connected = computed(() => stateConfirmed.value && bot.value.status === "connected");
const apiAvailable = computed(() => stateConfirmed.value && Boolean(bot.value.api_available));
const accountOnline = computed(() => getAccountOnline(bot.value));
const gatewayStatus = computed(() => getGatewayPresentation(bot.value, stateConfirmed.value));
const canSend = computed(() => stateConfirmed.value && canSendMessage(bot.value));
const accountProfile = computed(() => {
  const profile = bot.value.account_profile;
  return profile && String(profile.user_id) === String(bot.value.self_id)
    ? profile
    : null;
});
const profileNickname = computed(() =>
  accountProfile.value?.nickname?.trim() || (connected.value ? "暂未获取昵称" : "尚未连接机器人"),
);
const profileAccount = computed(() =>
  accountProfile.value?.user_id || (connected.value ? bot.value.self_id : null) || "—",
);
const profileLevel = computed(() => {
  const level = accountProfile.value?.level;
  return Number.isSafeInteger(level) && level >= 0 ? `LV ${level}` : "未知";
});
const today = computed(() =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date(clock.value)),
);
const liveLabels = {
  connected: "实时更新正常",
  connecting: "正在连接",
  reconnecting: "正在重新连接",
  disconnected: "实时连接未建立",
};
const metrics = computed(() => [
  {
    key: "gateway",
    label: "网关状态",
    value: gatewayStatus.value.value,
    note: gatewayStatus.value.note,
    icon: Connection,
    tone: "purple",
    status: gatewayStatus.value.online,
    offline: gatewayStatus.value.offline,
  },
  {
    key: "events",
    label: "累计事件",
    value: String(bot.value.event_count || 0),
    unit: "条",
    note: "本次服务运行期间",
    icon: ChatDotRound,
    tone: "blue",
  },
  {
    key: "heartbeat",
    label: "最近心跳",
    value: bot.value.last_heartbeat_at
      ? relativeTime(bot.value.last_heartbeat_at, clock.value)
      : "暂无心跳",
    note: bot.value.last_heartbeat_at
      ? formatTime(bot.value.last_heartbeat_at)
      : "收到心跳后自动更新",
    icon: Timer,
    tone: "green",
    small: true,
  },
  {
    key: "api",
    label: "消息发送",
    value: canSend.value ? "可发送" : "暂不可用",
    note: accountOnline.value === false
      ? "QQ 账号已离线，请重新登录"
      : apiAvailable.value
        ? accountOnline.value === true ? "API 通道已就绪" : "账号状态待确认"
        : connected.value
          ? "需要 API / Universal 连接"
          : "网关连接后可用",
    icon: Promotion,
    tone: "amber",
    small: true,
  },
]);

const loginForm = reactive({ username: "", secret: "", remember: false });
const loginFormRef = ref();
const usernameInput = ref();
const loginBusy = ref(false);
const loginError = ref("");
const loginRules = {
  username: [
    { required: true, message: "请输入管理员用户名", trigger: "blur" },
  ],
  secret: [{ required: true, message: "请输入管理员密码", trigger: "blur" }],
};
const manualRefreshing = ref(false);
const selectedRecord = ref(null);
const selectedSegmentIndex = ref(null);
const detailOpen = ref(false);
const detailTitle = ref("消息预览");

function setView(key) {
  if (!Object.hasOwn(viewInfo, key)) return;
  activeView.value = key;
  menuOpen.value = false;
  history.replaceState(null, "", `#${key}`);
  window.scrollTo({ top: 0, behavior: "instant" });
}
function showError(error) {
  if (error?.name !== "AbortError") ElMessage.error(errorMessage(error));
}
async function submitLogin() {
  if (
    loginBusy.value ||
    !(await loginFormRef.value.validate().catch(() => false))
  )
    return;
  loginBusy.value = true;
  loginError.value = "";
  try {
    await dashboard.login(loginForm.username, loginForm.secret, loginForm.remember);
    ElMessage.success("登录成功");
  } catch (error) {
    if (error.name !== "AbortError") loginError.value = error.message;
  } finally {
    loginForm.secret = "";
    loginBusy.value = false;
  }
}
async function signOut() {
  try {
    await dashboard.logout();
  } catch (error) {
    showError(error);
  }
}
async function refreshDashboard() {
  if (manualRefreshing.value) return;
  const epoch = sessionEpoch;
  manualRefreshing.value = true;
  try {
    await dashboard.refresh();
    if (apiAvailable.value) await dashboard.refreshProfile();
    if (!sessionIsCurrent(epoch)) return;
    ElMessage.success("数据已更新");
  } catch (error) {
    showError(error);
  } finally {
    manualRefreshing.value = false;
  }
}
function openPreview({ item, segmentIndex }) {
  const segment = eventPreviewSegments(item).find(entry => entry.index === segmentIndex);
  if (!segment) return;
  selectedRecord.value = item;
  selectedSegmentIndex.value = segment.index;
  detailTitle.value = `${segment.label}预览`;
  detailOpen.value = true;
}
function onResize() {
  isMobile.value = window.innerWidth < 761;
}
function onHashChange() {
  const key = location.hash.slice(1);
  setView(Object.hasOwn(viewInfo, key) ? key : "overview");
}

watch(
  [authenticated, apiAvailable, () => bot.value.self_id],
  ([signedIn, available]) => {
    if (signedIn && available) dashboard.refreshProfile().catch(() => {});
  },
);
watch(
  authenticated,
  async (value) => {
    sessionEpoch += 1;
    if (value) window.scrollTo({ top: 0, behavior: "instant" });
    if (!value) {
      detailOpen.value = false;
      selectedRecord.value = null;
      selectedSegmentIndex.value = null;
      menuOpen.value = false;
      loginForm.secret = "";
      await nextTick();
      usernameInput.value?.focus();
    }
  },
  { flush: "sync" },
);
onMounted(async () => {
  window.addEventListener("resize", onResize);
  window.addEventListener("hashchange", onHashChange);
  clockTimer = setInterval(() => {
    clock.value = Date.now();
  }, 30_000);
  await dashboard.initialize();
  if (!authenticated.value) {
    await nextTick();
    usernameInput.value?.focus();
  }
});
onUnmounted(() => {
  clearInterval(clockTimer);
  window.removeEventListener("resize", onResize);
  window.removeEventListener("hashchange", onHashChange);
});
</script>

<template>
  <div v-if="initializing" class="boot-screen" role="status">
    <div class="boot-mark">OB</div>
    <el-icon class="is-loading"><Loading /></el-icon>
    <p>正在连接工作台…</p>
  </div>
  <div v-else-if="!authenticated" class="login-page">
    <div class="login-theme-switcher"><ThemeSwitcher /></div>
    <div class="login-layout">
      <section class="login-introduction">
        <div class="login-brand">
          <span class="brand-symbol"
            ><svg viewBox="0 0 32 32">
              <rect
                x="5"
                y="6"
                width="9"
                height="20"
                rx="4.5"
                fill="currentColor"
              />
              <rect
                x="18"
                y="6"
                width="9"
                height="10"
                rx="4.5"
                fill="currentColor"
              />
              <rect
                x="18"
                y="20"
                width="9"
                height="6"
                rx="3"
                fill="currentColor"
                opacity=".55"
              /></svg></span
          ><strong>樱花猫</strong>
        </div>
        <p class="eyebrow">你的 ONEBOT 管理工作台</p>
        <h1>连接每一刻，<br />消息尽在掌握。</h1>
        <p class="login-description">
          实时事件、网关状态与消息发送，<br
            class="desktop-break"
          />在一个清晰的工作空间里完成。
        </p>
        <div class="login-illustration" aria-hidden="true">
          <div class="orbit orbit-one" />
          <div class="orbit orbit-two" />
          <div class="illustration-node node-chat">
            <el-icon><ChatDotRound /></el-icon>
          </div>
          <div class="illustration-node node-bell">
            <el-icon><Bell /></el-icon>
          </div>
          <div class="illustration-node node-link">
            <el-icon><Connection /></el-icon>
          </div>
          <div class="illustration-core">
            <Connection /><span>ONEBOT 11</span>
          </div>
          <span class="orbit-spark spark-one" /><span
            class="orbit-spark spark-two"
          />
        </div>
        <div class="login-benefits">
          <span
            ><el-icon><CircleCheck /></el-icon>实时事件</span
          ><span
            ><el-icon><CircleCheck /></el-icon>统一管理</span
          ><span
            ><el-icon><CircleCheck /></el-icon>安全登录</span
          >
        </div>
      </section>
      <el-card class="login-card" shadow="never">
        <div class="login-card-heading">
          <span class="login-lock"
            ><el-icon><Lock /></el-icon
          ></span>
          <h2>欢迎回来</h2>
          <p>使用管理员账号登录工作台</p>
        </div>
        <el-form
          ref="loginFormRef"
          :model="loginForm"
          :rules="loginRules"
          label-position="top"
          size="large"
          @submit.prevent="submitLogin"
        >
          <el-form-item label="用户名" prop="username"
            ><el-input
              id="login-username"
              ref="usernameInput"
              v-model="loginForm.username"
              autocomplete="username"
              placeholder="请输入管理员用户名"
              :prefix-icon="User"
          /></el-form-item>
          <el-form-item label="密码" prop="secret"
            ><el-input
              id="login-password"
              v-model="loginForm.secret"
              type="password"
              show-password
              autocomplete="current-password"
              placeholder="请输入管理员密码"
              :prefix-icon="Lock"
          /></el-form-item>
          <el-checkbox v-model="loginForm.remember" class="login-remember" :disabled="loginBusy">
            保存 Token（30 天免登录）
          </el-checkbox>
          <el-alert
            v-if="loginError || sessionError"
            :title="loginError || sessionError"
            type="error"
            :closable="false"
            show-icon
            class="login-error"
          />
          <el-button
            id="login-button"
            class="login-submit"
            type="primary"
            native-type="submit"
            size="large"
            :loading="loginBusy"
            >{{ loginBusy ? "正在登录" : "登录工作台"
            }}<el-icon v-if="!loginBusy"><ArrowRight /></el-icon
          ></el-button>
        </el-form>
        <p class="login-session">
          <el-icon><Lock /></el-icon>{{ loginForm.remember ? "登录状态保留 30 天，退出登录后立即失效" : "管理员专用 · 未勾选时登录有效期 12 小时" }}
        </p>
      </el-card>
    </div>
    <footer class="login-footer">
      樱花猫 <span>·</span> OneBot 11 管理台
    </footer>
  </div>
  <div v-else class="workspace-shell" :class="{ 'workspace-overview': activeView === 'overview', 'workspace-terminal': activeView === 'logs' }">
    <aside class="sidebar">
      <AppSidebar
        :active-view="activeView"
        :connected="connected"
        :gateway-status="gatewayStatus"
        :self-id="bot.self_id || ''"
        @navigate="setView"
        @logout="signOut"
      />
    </aside>
    <el-drawer
      v-model="menuOpen"
      direction="ltr"
      :with-header="false"
      size="252px"
      class="navigation-drawer"
      ><AppSidebar
        :active-view="activeView"
        :connected="connected"
        :gateway-status="gatewayStatus"
        :self-id="bot.self_id || ''"
        @navigate="setView"
        @logout="signOut"
    /></el-drawer>
    <main class="workspace-main">
      <header class="topbar">
        <div class="topbar-leading">
          <el-button
            class="mobile-menu"
            text
            circle
            :icon="Menu"
            aria-label="打开导航"
            @click="menuOpen = true"
          /><el-breadcrumb separator="/"
            ><el-breadcrumb-item>工作空间</el-breadcrumb-item
            ><el-breadcrumb-item>{{
              currentView.title
            }}</el-breadcrumb-item></el-breadcrumb
          >
        </div>
        <div class="topbar-actions">
          <ThemeSwitcher />
          <span
            class="live-chip"
            :class="{ online: streamStatus === 'connected' }"
            ><i
              class="status-pip"
              :class="{ online: streamStatus === 'connected' }"
            />{{ liveLabels[streamStatus] }}</span
          ><span class="today">{{ today }}</span
          ><el-tooltip content="刷新数据" placement="bottom"
            ><el-button
              circle
              :icon="Refresh"
              :loading="manualRefreshing"
              aria-label="刷新数据"
              @click="refreshDashboard"
          /></el-tooltip>
        </div>
      </header>
      <div class="page-content" :class="{ 'overview-page': activeView === 'overview', 'terminal-page': activeView === 'logs' }">
        <div class="page-heading">
          <div>
            <p class="eyebrow">
              {{ currentView.eyebrow }}<span class="eyebrow-line" />
            </p>
            <h1>{{ currentView.title }}</h1>
            <p>{{ currentView.description }}</p>
          </div>
          <el-tag
            v-if="activeView === 'setup'"
            :type="gatewayStatus.online ? 'success' : gatewayStatus.offline ? 'danger' : 'info'"
            effect="light"
            round
            >{{ gatewayStatus.label }}</el-tag
          >
        </div>
        <el-alert
          v-if="sessionError"
          :title="sessionError"
          type="warning"
          :closable="false"
          show-icon
          class="connection-alert"
        />

        <section v-if="activeView === 'overview'" class="overview-view">
          <el-card class="bot-profile-card" shadow="never">
            <div class="bot-profile-heading"><h2>机器人账号</h2></div>
            <div class="bot-profile-content">
              <el-avatar :size="72" :src="accountProfile?.avatar_url || ''" alt="机器人头像" class="bot-profile-avatar">
                <el-icon><User /></el-icon>
              </el-avatar>
              <div class="bot-profile-name">
                <span>用户名</span>
                <strong>{{ profileNickname }}</strong>
              </div>
              <div class="bot-profile-field">
                <span>账号</span><strong>{{ profileAccount }}</strong>
              </div>
              <div class="bot-profile-field">
                <span>等级</span><strong>{{ profileLevel }}</strong>
              </div>
            </div>
          </el-card>
          <MessageFeed :items="events" :self-id="bot.self_id || ''" @preview="openPreview" />
          <div class="metrics-grid">
            <el-card
              v-for="metric in metrics"
              :key="metric.key"
              class="metric-card"
              shadow="never"
              ><div class="metric-heading">
                <span>{{ metric.label }}</span
                ><span class="metric-icon" :class="metric.tone"
                  ><el-icon><component :is="metric.icon" /></el-icon
                ></span>
              </div>
              <div
                class="metric-value"
                :class="{
                  'metric-value-small': metric.small,
                  'value-online': metric.status,
                  'value-offline': metric.offline,
                }"
              >
                {{ metric.value
                }}<small v-if="metric.unit">{{ metric.unit }}</small>
              </div>
              <p class="metric-note">{{ metric.note }}</p></el-card
            >
          </div>
        </section>

        <section v-else-if="activeView === 'logs'" class="logs-view">
          <LogTerminal :items="logs" :live-status="streamStatus" />
        </section>

        <section v-else-if="activeView === 'settings'" class="settings-view">
          <BotSettings
            :load-settings="dashboard.loadSettings"
            :save-settings="dashboard.saveSettings"
            :load-provider-settings="dashboard.loadProviderSettings"
            :save-provider-settings="dashboard.saveProviderSettings"
            :fetch-provider-models="dashboard.fetchProviderModels"
          />
        </section>

        <section v-else-if="activeView === 'updates'" class="updates-view">
          <SystemUpdates
            :load-version="dashboard.loadSystemVersion"
            :check-updates="dashboard.checkSystemUpdates"
            :save-settings="dashboard.saveUpdateSettings"
            :start-update="dashboard.requestSystemUpdate"
          />
        </section>
        <section v-else class="setup-view">
          <ConnectionGuide :gateway-status="gatewayStatus" />
        </section>
        <footer class="page-footer">
          <span>樱花猫 v{{ appVersion }} <span>·</span> OneBot 11 管理台</span
          ><span
            >{{ lastUpdated ? `更新于 ${formatTime(lastUpdated)}` : "等待数据"
            }}<i />消息与日志在重启后清空</span
          >
        </footer>
      </div>
    </main>
    <el-drawer
      v-model="detailOpen"
      :title="detailTitle"
      :size="isMobile ? '100%' : '560px'"
      class="detail-drawer"
      destroy-on-close
    >
      <template v-if="selectedRecord">
        <div class="detail-labels">
          <el-tag :type="eventKind(selectedRecord).tagType">{{
            eventKind(selectedRecord).label
          }}</el-tag>
          <el-tag :type="selectedRecord.source === 'preview' ? 'warning' : 'info'">{{
            sourceLabel(selectedRecord.source)
          }}</el-tag>
        </div>
        <div class="detail-conversation">
          <EventAvatar :item="selectedRecord" :size="48" />
          <div><strong>{{ eventActor(selectedRecord) }}</strong><span>{{ eventContext(selectedRecord) }}</span></div>
        </div>
        <EventMessageDetail
          :key="`${selectedRecord.id}:${selectedSegmentIndex}`"
          :item="selectedRecord"
          :segment-index="selectedSegmentIndex"
        />
        <el-descriptions :column="1" border>
          <el-descriptions-item label="接收时间">{{
            formatTime(selectedRecord.received_at, true)
          }}</el-descriptions-item>
          <el-descriptions-item label="发送者">{{
            eventActor(selectedRecord)
          }}</el-descriptions-item>
          <el-descriptions-item label="会话">{{
            eventContext(selectedRecord)
          }}</el-descriptions-item>
          <el-descriptions-item label="机器人账号">{{
            selectedRecord.payload?.self_id || "—"
          }}</el-descriptions-item>
        </el-descriptions>
      </template>
    </el-drawer>
  </div>
</template>
