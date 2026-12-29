export const auroraFragment = `
precision highp float;
uniform vec2 size;
uniform float phase;
uniform vec3 palette[4];
const float tau = 6.2831853;
float bell(float v) { return exp2(-v * v); }
float spot(vec2 p, vec2 c, vec2 radius) {
  vec2 d = (p - c) / radius;
  return exp2(-dot(d, d));
}

// Each fold has a narrow lit edge, a soft veil on one side and a moving focus.
vec3 fold(float d, float width, float focus, vec3 tint, float edge) {
  float w = d / width;
  float veil = bell(w) * smoothstep(-.075, .22, w);
  float ribbon = bell(w * 4.5) * smoothstep(-.025, .04, w);
  float glint = bell(d * 76.) * edge;
  float rim = bell((w - .135)*48.) + .42*bell((w - .18)*66.);
  return tint * (veil * .26 + ribbon * .25 + glint * .67 + rim*edge*.29) * focus;
}
void main() {
  vec2 uv = gl_FragCoord.xy / size;
  float x = uv.x, y = 1. - uv.y;
  float t = phase * tau;
  vec2 p = vec2(x,y);
  float drift = sin(t - x*3.2);
  float sway = sin(t*2. + x*3.6 + .6);
  float breathe = .5 + .5 * sin(t*2. - .9);

  // A canopy of green light over a lagoon, fading to deep blue at the foot.
  vec3 sky = mix(vec3(.035,.39,.255), vec3(.0,.245,.44), smoothstep(.07,.62,y+.19*x));
  sky = mix(sky, vec3(.002,.043,.19), smoothstep(.39,1.,y));
  sky += vec3(.56,.44,.015)*spot(p,vec2(.13+.09*sin(t),-.03),vec2(.5,.43));
  sky += vec3(.025,.25,.23)*spot(p,vec2(.98,.08+.08*cos(t)),vec2(.47,.43));
  sky += vec3(.0,.19,.25)*spot(p,vec2(.28+.14*cos(t),.51),vec2(.46,.20));
  sky += vec3(.01,.04,.22)*spot(p,vec2(.84,.72),vec2(.38,.32));

  // Soft shafts of light pass behind the fabric on slightly different axes.
  float a = (x - .15 - .055*sin(t)) / (y + 1.13) + .023*cos(2.*t+y*2.);
  float rays = .14*bell((a-.08)*12.) + .18*bell((a-.14)*28.)
    + .063*bell((a-.022)*67.) + .10*bell((a-.24)*19.)
    + .12*bell((a+.09)*12.) + .055*bell((a-.34)*48.);
  sky += vec3(.82,.93,.49)*rays*bell(y*1.72);
  float light = x + .54*y + .065*sin(t+.6*y);
  float strands = .15*bell((light-.69)*12.) + .12*bell((light-.74)*39.)
    + .06*bell((light-.77)*100.) + .16*bell((light-.91)*19.)
    + .08*bell((light-.935)*48.) + .035*bell((light-.823)*80.);
  sky += vec3(.51,.91,.72)*strands*bell(y*1.58);
  sky += vec3(.62,.95,.5)*bell((x+.38*y-.4+.10*sin(t))*22.)*.21*bell(y*2.6);
  sky *= .78 + .22*bell((x-.48)*2.1);

  // Curves cross, change thickness and catch the light independently.
  float arc = .51 + .19*sin(3.75*x-.84) + .064*drift + .025*sway;
  float swell = .54 - .19*sin(4.3*x-1.6) + .075*cos(t+3.*x) + .021*sway;
  float lace = .63 + .12*sin(5.*x-2.6+.5*sin(t)) - .052*sway;
  float g = .38 + .62*bell((x-.34-.34*cos(t))*3.4);
  float b = .33 + .67*bell((x-.64-.32*sin(t))*3.);
  vec3 jade = vec3(.40,1.,.54), ice = vec3(.32,.85,1.);
  sky += fold(arc-y,.17+.094*drift,g,jade,.39);
  sky += fold(arc+.054+.047*sin(5.3*x+t)-y,.085,g,vec3(.69,1.,.49),.15)*.59;
  sky += fold(y-swell,.14+.048*sway,b,ice,.46);
  sky += fold(y-swell-.035-.055*cos(5.9*x+t),.09,b,ice,.21)*.65;
  sky += fold(lace-y,.10+.047*drift,.32+.43*b,vec3(.11,.68,1.),.23);
  sky += fold(y-lace+.036*sin(x*3.+t),.19,g,vec3(.11,.53,1.),.16)*.66;
  sky += vec3(.16,.23,.18)*bell((arc-swell)*7.)*bell((y-arc)*9.)*(.44+.56*breathe);
  float sheen = bell((x-.5-.52*sin(t)) * 6.);
  sky += vec3(.43,.64,.56)*sheen*bell((arc-y)*24.)*(.44+.42*breathe);
  sky += vec3(.15,.43,.84)*bell((swell-y)*31.)*bell((x-.57+.37*cos(t))*7.);

  // A second blue current rolls along the lower edge of the card.
  float low = .89-.14*x+.072*sin(x*5.+t)+.035*cos(7.*x-2.*t);
  sky += fold(y-low,.17,b,vec3(.07,.64,1.),.36);
  sky += vec3(.02,.22,.35)*bell((low-y)*11.)*bell((x-.72-.25*sin(t))*4.);
  sky *= .76+.24*bell((x-.5)*2.);
  sky += vec3(.005,.19,.32)*spot(p, vec2(.5+.32*sin(t),.98),vec2(.26,.073));
  sky = sky / (1. + max(sky-.78,0.)*.83);
  // Retain neutral glints and the depth of every fold while recoloring
  // the sun, canopy, turquoise bands and blue shadows independently.
  float white = min(sky.r, min(sky.g, sky.b));
  sky = vec3(white)
    + palette[0] * max(sky.r - sky.b, 0.)
    + palette[1] * max(sky.g - max(sky.r, sky.b), 0.)
    + palette[2] * (min(sky.g, sky.b) - white)
    + palette[3] * max(sky.b - sky.g, 0.);
  float grain = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
  gl_FragColor = vec4(sky + (grain-.5)/225.,1.);
}
`;
