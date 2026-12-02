import { test, request as pr } from '@playwright/test';
import { loadEnv } from '../../../utils/env';
import { adminApi, sendOk } from '../../../utils/epicOwnership';

test('PROBE connectors @epic-367', async () => {
    const grant = await pr.newContext({ ignoreHTTPSErrors: true });
    const admin = adminApi(grant, loadEnv());
    const v2 = (await sendOk(admin, 'POST', '/api/v2/connectors/list', { itemsPerPage: 200, pageNumber: 1 })).json as any;
    console.log('PROBE v2', (v2.items ?? v2.connectors ?? v2).map((c: any) => c.name + '|' + c.version + '|' + (c.interfaces ?? []).map((x: any) => x.code ?? x).slice(3).join('+')).join(' ;; '));
    const v1 = (await sendOk(admin, 'GET', '/api/v1/connectors')).json as any[];
    console.log('PROBE v1', v1.map((c) => c.name).join(' ;; '));
    await admin.dispose(); await grant.dispose();
});
