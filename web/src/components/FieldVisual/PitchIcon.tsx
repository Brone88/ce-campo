/** Campo da calcio stilizzato (contorno, linea di metà campo, cerchio): colore e larghezza dal contesto. */
export function PitchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="-11.72 0.12 88.44 109" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeOpacity="0.4">
        <path vectorEffect="non-scaling-stroke" d="M14.6948 0.618652L76.2156 18.2594L50.3057 108.618L-11.2151 90.9773L14.6948 0.618652Z" />
        <path vectorEffect="non-scaling-stroke" transform="translate(1.602 45.317)" d="M0.137695 0.480469L61.6584 18.1213" />
        <path
          vectorEffect="non-scaling-stroke"
          transform="translate(19.997 42.115)"
          d="M24.0385 15.8111C22.2117 22.1818 15.5664 25.8653 9.19572 24.0386C2.82504 22.2118 -0.858533 15.5665 0.968231 9.19578C2.79499 2.8251 9.44034 -0.858471 15.811 0.968293C22.1817 2.79506 25.8653 9.4404 24.0385 15.8111Z"
        />
      </g>
    </svg>
  );
}
