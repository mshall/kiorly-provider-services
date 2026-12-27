import { ClinicP2pVideoAdapter, MockVideoAdapter, videoAdapter } from './video';

describe('telemedicine video adapters', () => {
  it('Video: only mock and clinic-p2p exist; the Clinic-owned mode never creates rooms or tokens (no media/vendor in Kiorly)', async () => {
    const p2p = new ClinicP2pVideoAdapter();
    expect(p2p).toMatchObject({ mode: 'clinic-p2p', name: 'clinic-p2p' });
    await expect(p2p.createRoom()).rejects.toThrow('CLINIC_OWNS_CALL');
    await expect(p2p.issueToken()).rejects.toThrow('CLINIC_OWNS_CALL');
    expect((await new MockVideoAdapter().createRoom('s1')).roomName).toBe('kxmock-s1');
    expect(videoAdapter().name).toBe('mock');
  });
});
