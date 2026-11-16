import {expect} from 'vitest';
import {installLegacyTradingFixtures} from './legacy-trading-fixture';
installLegacyTradingFixtures(()=>/[/\\](subscriptions|subscriptions-http|subscription-core)\.test\.ts$/.test(expect.getState().testPath||''));
