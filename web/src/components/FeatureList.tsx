import { Icon } from './Icon';

export function FeatureList({ features }: { features: string[] }) {
  return (
    <ul className="features">
      {features.map((f) => (
        <li key={f}>
          <Icon name="check" /> {f}
        </li>
      ))}
    </ul>
  );
}
