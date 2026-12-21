import { SERVICE_HANDLE_EXPOSURE, MARKETPLACE_LOCAL_ONLY_HANDLES } from '@kiorly/platform/service-ports/owner-port-catalogue';
import { BRIDGED_HANDLES } from '../src/marketplace-bridge/marketplace-handles';

describe('marketplace handles: completeness of the bridge', () => {
  it('every handle the provider bridge stands in for is exposed by the package catalogue or explicitly local-only', () => {
    for (const key of Object.keys(BRIDGED_HANDLES)) {
      const exposed = SERVICE_HANDLE_EXPOSURE[key]?.zone === 'MARKETPLACE';
      expect([key, exposed || MARKETPLACE_LOCAL_ONLY_HANDLES.includes(key)]).toEqual([key, true]);
    }
  });
});
