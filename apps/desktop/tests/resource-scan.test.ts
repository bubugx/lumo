import {describe, expect, it, vi} from 'vitest';
import {createResourceScanner, mergeScannedResources} from '../src/lib/resource-scan';
import type {Resource} from '../src/lib/types';

const resource = (id: string, path: string, content = 'rule'): Resource => ({id, path, content, name:id, kind:'rule', enabled:true});

describe('resource scan during navigation', () => {
  it('shares concurrent reads but a subsequent refresh reads the filesystem again', async () => {
    let finish!: (resources:Resource[]) => void;
    const read = vi.fn(() => new Promise<Resource[]>(resolve => {finish=resolve;}));
    const scan = createResourceScanner(read);
    const first=scan('/a'), second=scan('/a');
    expect(first).toBe(second);
    expect(read).toHaveBeenCalledTimes(1);
    finish([]);
    await first;
    const third=scan('/a');
    expect(read).toHaveBeenCalledTimes(2);
    finish([]);
    await third;
  });
  it('allows retry after a failed read', async () => {
    const read=vi.fn().mockRejectedValueOnce(Error('unavailable')).mockResolvedValueOnce([]);
    const scan=createResourceScanner(read);
    await expect(scan('/a')).rejects.toThrow('unavailable');
    await expect(scan('/a')).resolves.toEqual([]);
  });
  it('keeps the snapshot reference for unchanged results and preserves enablement', () => {
    const current=[{...resource('a','/a/rule'),enabled:false}];
    expect(mergeScannedResources(current,['/a'],[resource('a','/a/rule')])).toBe(current);
  });
  it('keeps concurrent workspace results and toggles, replaces changed content, removes missing resources', () => {
    const other=resource('b','/b/rule');
    const current=[other,{...resource('a','/a/rule'),enabled:false},resource('removed','/a/missing')];
    const next=mergeScannedResources(current,['/a'],[resource('a','/a/rule','changed')]);
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(other);
    expect(next[1]).toMatchObject({content:'changed',enabled:false});
  });
});
