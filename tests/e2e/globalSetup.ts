import { makeVideo } from './scenes';

export default function globalSetup(): void {
  makeVideo('pizza');
  makeVideo('gateau');
  makeVideo('uni');
  makeVideo('coupee');
}
