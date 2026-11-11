// Harness-only mount for single parts of the Scope Editor (`?part=insights` or `?part=map`).
import { useState } from 'preact/hooks';
import { Insights } from './insights/Insights';
import { TreeMap } from './map/TreeMap';

export function Part({ name }: { name: string }) {
  const [zoom, setZoom] = useState('');
  return (
    <div class="rs-editor rs-part" data-part={name}>
      {name === 'map' ? <TreeMap zoom={zoom} onZoom={setZoom} /> : <Insights />}
    </div>
  );
}
