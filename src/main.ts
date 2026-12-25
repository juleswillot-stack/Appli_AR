import './styles.css';
import { App } from './app/app';
import { installErrorCapture } from './app/errors';
import { installUpdates } from './app/update';

installErrorCapture();
new App();

if (import.meta.env.PROD) installUpdates();
