import { formatDistance, moneyLabel } from '../booking/quote';
import { useNavigate } from 'react-router-dom';
import { beginPageTransition } from '../motion/pageTransition';
import { DeliveryLabels } from '../components/DeliveryLabels';
import { DeliveryStopContent } from './DeliveryStopContent';
import {
  deliveryContentKind,
  deliveryStatusTone,
  showsViewBids,
  type CustomerDelivery,
} from './rules';
import { customerListStatusLabel } from './tracking';

export function DeliveryCard({
  delivery,
}: {
  delivery: CustomerDelivery;
  cached?: boolean;
}) {
  const navigate = useNavigate();
  const kind = deliveryContentKind(delivery.parcelDescription);
  const offers = showsViewBids(delivery);
  const tone = deliveryStatusTone(delivery.status, offers);

  return (
    <article className="delivery-card">
      <button type="button" className="delivery-card-open" onClick={() => beginPageTransition(() => navigate(`/deliveries/${delivery.id}`), `/deliveries/${delivery.id}`)}>
        <span className="delivery-badge">
          <DeliveryLabels kind={kind} serviceClass={delivery.serviceClass} />
        </span>
        <span className="delivery-status" style={{ background: tone.background, color: tone.color }}>
          {customerListStatusLabel(delivery)}
        </span>
        <span className="delivery-stop delivery-stop-with-pin">
          <DeliveryStopContent address={delivery.pickupAddress} dropoff={false} />
        </span>
        <span className="delivery-stop delivery-stop-with-pin">
          <DeliveryStopContent address={delivery.dropoffAddress} dropoff />
        </span>
        {delivery.estimate ? <span className="delivery-stop">Estimated distance {formatDistance(delivery.estimate.distanceMeters)}{delivery.currency ? ` · Estimated price ${moneyLabel(delivery.estimate.suggestedPrice, delivery.currency)}` : ''}</span> : null}
      </button>
    </article>
  );
}
