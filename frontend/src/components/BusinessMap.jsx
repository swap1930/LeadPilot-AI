import { useEffect } from 'react'
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { Link } from 'react-router-dom'

delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

function Recenter({ center }) {
  const map = useMap()
  useEffect(() => {
    if (center?.lat && center?.lon) {
      map.setView([center.lat, center.lon], 13)
    }
  }, [center, map])
  return null
}

function ResizeMap() {
  const map = useMap()

  useEffect(() => {
    const container = map.getContainer()
    const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }))
    observer.observe(container)
    map.invalidateSize({ pan: false })
    return () => observer.disconnect()
  }, [map])

  return null
}

export default function BusinessMap({ center, businesses = [], height = '360px', fill = false }) {
  const validPins = businesses.filter((b) => b.geo?.lat != null && b.geo?.lon != null)
  const mapCenter =
    center?.lat && center?.lon
      ? [center.lat, center.lon]
      : validPins.length > 0
      ? [validPins[0].geo.lat, validPins[0].geo.lon]
      : [18.5204, 73.8567]

  return (
    <div
      className={`rounded-xl overflow-hidden border border-slate-200 bg-white ${fill ? 'min-h-0 flex-1' : ''}`}
      style={fill ? undefined : { height }}
    >
      <MapContainer center={mapCenter} zoom={13} className="w-full h-full">
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <ResizeMap />
        <Recenter center={center} />
        {validPins.map((biz) => (
          <Marker key={biz.id} position={[biz.geo.lat, biz.geo.lon]}>
            <Popup>
              <div className="text-xs space-y-1">
                <div className="font-semibold text-slate-900">{biz.name}</div>
                <div className="text-slate-600">{biz.category}</div>
                <div className="text-slate-500">{biz.address}</div>
                <Link to={`/businesses/${biz.id}`} className="text-blue-600 font-medium hover:underline block pt-1">
                  View details
                </Link>
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  )
}
