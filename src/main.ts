import './styles.css';
import { App } from './app/app';
import { installErrorCapture, reportError } from './app/errors';

installErrorCapture();
new App();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .catch((e) => reportError('service worker', e));
}
