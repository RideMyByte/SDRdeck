// A mistake in one view must not take the whole page down with it.
import { Component, type ComponentChildren } from 'preact';
import { tr } from './i18n';

export class Safe extends Component<{ children: ComponentChildren }, { error: string | null }> {
  state = { error: null as string | null };
  componentDidCatch(e: unknown) { console.error(e); this.setState({ error: e instanceof Error ? e.message : String(e) }); }
  render() {
    if (this.state.error === null) return this.props.children;
    return <div class="panel" role="alert"><p>{tr('viewBroken')}</p><p><small class="muted">{this.state.error}</small></p><button onClick={() => this.setState({ error: null })}>{tr('again')}</button></div>;
  }
}
