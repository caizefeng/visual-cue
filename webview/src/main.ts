import type { HostToWebview } from '../../shared/protocol';
import { App, VsCodeApi } from './app';

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const app = new App(vscode);
(window as unknown as { __visualLink: App }).__visualLink = app;

window.addEventListener('message', (e: MessageEvent<HostToWebview>) => {
  void app.onMessage(e.data);
});

window.addEventListener('error', (e) => {
  vscode.postMessage({ type: 'log', level: 'error', message: `${e.message} @ ${e.filename}:${e.lineno}` });
});
window.addEventListener('unhandledrejection', (e) => {
  vscode.postMessage({ type: 'log', level: 'error', message: `unhandled: ${String(e.reason?.stack ?? e.reason)}` });
});

vscode.postMessage({ type: 'ready' });
