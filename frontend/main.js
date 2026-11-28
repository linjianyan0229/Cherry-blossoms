import { createApp, h } from "vue";
import { ElConfigProvider } from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/es/components/message/style/css";
import App from "./App.vue";
import { initializeTheme } from "./composables/useTheme.js";
import "./themes.css";
import "./styles.css";
import "./dropdowns.css";

initializeTheme();

createApp({
  render: () => h(ElConfigProvider, { locale: zhCn }, () => h(App)),
}).mount("#app");
