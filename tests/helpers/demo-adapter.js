// In-memory test double isolating simulated storage state from BrowserAdapter.
export class DemoAdapter {
  constructor(state, fixture = []) {
    this.state = state;
    this.fixture = fixture;
  }
  async search(row) {
    return this.fixture.find(
      x => x.rank === row.rank && x.artist.toLowerCase() === row.artist.toLowerCase() && x.title.toLowerCase() === row.title.toLowerCase()
    )?.candidates || [];
  }
  async contains(target, id) {
    return (this.state.demoLists[target] || []).includes(id) ? 'present' : 'absent';
  }
  async add(target, item) {
    const a = this.state.demoLists[target] ??= [];
    if (!a.includes(item.id)) {
      a.push(item.id);
      const notes = this.state.demoLists['notes:' + target] ??= {};
      if (typeof item.note === 'string') notes[item.id] = item.note;
    }
  }
  async snapshot(target) {
    return {
      ids: [...(this.state.demoLists[target] || [])],
      complete: true,
      notes: {...(this.state.demoLists['notes:' + target] || {})},
      title: '测试豆列',
      owner: 'demo',
      total: (this.state.demoLists[target] || []).length,
    };
  }
  async snapshotOrdered(target) {
    const s = await this.snapshot(target);
    return {...s, ids: s.ids.reverse(), displayOrder: 'newest'};
  }
}
