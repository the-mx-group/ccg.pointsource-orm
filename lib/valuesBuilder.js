var _ = require('lodash'),
    async = require('async'),
    Q = require('q'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    VALUE_CONVERTERS = require('./valueConverters'),
    util = require('util'),
    generator = require('./generator'),
    uuid = require('node-uuid'),
    shortid = require('shortid'),
    JSONPath = require('jsonpath-plus'),
    logger = require('winston'),
    util = require('util');

function ValueBuilder() {
    var self = this;
    this._values = null;
    this._model = null;
    this.visitorStack = [];
    this.isNull = function(value){
        if (_.isNil(value)) {
            return true;
        }
        return this._model.orm.options.spaceIsNull && value === ' ' || false;
    }

    this.build = function (values, model, options, next) {
        if (next === undefined)
        {
            next = options;
            options = null;
        }

        var cloned = _.cloneDeep(model.attributes);
        this._values = values;
        this._model = model;
        this.pathStack = [];
        this.options = options || {};
        async.forEachOfSeries(cloned, function (a, index, callback) {
            Q.when(a.accept(self), function (keepGoing) {
                callback(_.isNil(keepGoing) || keepGoing ? null : 'Stop');
            }, function (err) {
                callback(err);
            });
        }, function (err) {
            next(err !== 'Stop' ? err : null, cloned);
        });
    }
}


ValueBuilder.prototype.getSelectorPath = function(attribute){
    return attribute.fieldPath;
}

ValueBuilder.prototype.begin = function(attribute){
    var pathSegment = this.getSelectorPath(attribute);
    this.pathStack.push(pathSegment);
}

ValueBuilder.prototype.end = function(attribute){
    this.pathStack.pop();
    if (this.visitorStack.length > 0)
    {
        var v = this.visitorStack.pop();
        if (_.isFunction(v.end))
        {
            v.end(attribute);
        }
    }
}


function extendAttribute(attribute){
    // This is to ensure all Number attributes are properly typed before going into the database
    if (attribute.type === FIELD_TYPES.NUMBER) {
        Object.defineProperty(attribute, 'value', {
            localValue : null,
            get: function () {
                if (_.isFunction(this.localValue)) {
                    return this.localValue.call(this.arguments);
                }
                return this.localValue;
            },
            set: function (v) {
                if (_.isFunction(v)) {
                    this.localValue = v;
                } else {

                    if (_.isNil(v) || isNaN(v)) {
                        this.localValue = v;
                    }else{
                        this.localValue = Number(v);
                    }
                }
            }
        });
    }
}

ValueBuilder.prototype.visit = function(attribute){
}

function RawValueBuilder(){
    ValueBuilder.call(this);
}


function getRawVisitor(attribute){
    if (attribute.type === FIELD_TYPES.ARRAY)
    {
        return new RawArrayValueVisitor();
    }
    return new RawValueVisitor();
}


RawValueBuilder.prototype.visit = function(attribute){
    extendAttribute(attribute);
    var visitor = getRawVisitor(attribute);
    this.visitorStack.push(visitor);
    return visitor.visit(attribute, this._values, this._model, this.isNull.bind(this));
}

util.inherits(RawValueBuilder, ValueBuilder);

function RawValueVisitor(){}

RawValueVisitor.prototype.visit = function(attribute, documentValues, model, nullComparator){
    var type = attribute.type;
    if (type === FIELD_TYPES.OBJECT || type === FIELD_TYPES.ARRAY || attribute.sqlOnly) {
        return true;
    }
    var deferred = Q.defer();
    var value = null;
    var column = attribute.column;
    if (column) {
        if (_.isArray(column))
        {
            value = [];
            _.forEach(column, function(c){
                var found = documentValues[c];
                if (found)
                {
                    value.push(found.trim());
                }
            });
            value = value.join('_');
        }else {
            value = documentValues[column];
            // If the value is a space, we need to treat it as null
            if (nullComparator(value))
            {
                value = null;
            }
        }
    }

    Q.fcall(function () {

        if (typeof attribute.value === 'function') {
            value = attribute.value.call(model.getSchema(), value, documentValues);
        }
        var converter = attribute.converter || VALUE_CONVERTERS.get(type);
        if (converter && typeof converter.fromRaw === 'function') {
            value = converter.fromRaw(value, documentValues, attribute);
        }

        if (nullComparator(value)) {
            return null;
        }

        return value;

    }).then(function (value) {
        attribute.value = value;
        deferred.resolve();
    }, function (err) {
        deferred.reject(err);
    });

    return deferred.promise;
}

function RawArrayValueVisitor(){
    RawValueVisitor.call(this);
}



RawArrayValueVisitor.prototype.end = function(attribute){
}

util.inherits(RawArrayValueVisitor, RawValueVisitor);

function DocumentValueVisitor(){
}

function getValueFromDoc(document, path){
    return JSONPath({json: document, path: path});
}


DocumentValueVisitor.prototype.visit = function(attribute, documentValues, fullPathStack, options, model){
    var self = this;
    var type = attribute.type;
    if (type === FIELD_TYPES.OBJECT ||
        type === FIELD_TYPES.ARRAY ||
        attribute.sqlOnly) {
        return true;
    }
    var path = fullPathStack.join('.');
    // This is a small oddity.  If there is an indexed element sought with a array.[1].someField
    // it must appear without the '.' character.  So it must look like array[1].someField
    // the following string replace corrects this
    path = path.replace(/\.\[/g, '[');
    var result = null;
    try {
        result = getValueFromDoc(documentValues, path);
    }catch (e){
        // I have seen this happen with json paths like [(@grades.length-1)] for example.  If the element does not exist,
        // then an exceotion is thrown.  It doesn't mean it's bad, its just invalid json path at this time.  No
        // need to log it.

        //logger.debug(util.format('Exception caught executing json path on document: %s, for path: %s.  Error: %s',
        //    documentValues, path, _.isObject(e) ? JSON.stringify(e) : e));
        return true;
    }
    var value = result && result.length === 1 ? result[0] : null;

    var deferred = Q.defer();
    Q.fcall(function () {

        if (options.skipConversion)
        {
            return value;
        }

        if (attribute.relationship && attribute.relationship.inherits) {
            // If this is an extends, then the value needs to be the values object;
            value = documentValues;
        }
        var type = attribute.type;
        // Generate any value
        if (!value && type === FIELD_TYPES.UUID) {
            value = generator.uuid();
        } else if (!value && type === FIELD_TYPES.SHORT_ID) {
            value = generator.shortId();
        } else if (!value && type === FIELD_TYPES.UNIQUE_NUMBER) {
            value = generator.uniqueNumber();
            if (attribute.prefix) {
                value = attribute.prefix + value;
            }
        } else if (typeof attribute.value === 'function') {
            // If the value for the field is null, then use the complete object
            value = attribute.value.call(model.getSchema(), value, self._values);
        } else {
            var converter = attribute.converter || VALUE_CONVERTERS.get(type);
            if (converter && typeof converter.toRaw === 'function') {
                return Q.when(converter.toRaw(value, documentValues, attribute));
            }
        }
        return value;

    }).then(function (value) {
        attribute.value = value;
        deferred.resolve();
    }, function(err){
        deferred.reject(err);
    })
    return deferred.promise;
}

function DocumentArrayValueVisitor(){
    DocumentValueVisitor.call(this);
}

DocumentArrayValueVisitor.prototype.end = function(attribute)
{
}


util.inherits(DocumentArrayValueVisitor, DocumentValueVisitor);

function getValueVisitor(attribute){
    if (attribute.type === FIELD_TYPES.ARRAY){
        return new DocumentArrayValueVisitor();
    }else{
        return new DocumentValueVisitor();
    }
}

function DocumentValueBuilder(){
    ValueBuilder.call(this);
}

/**
 * If the attribute has a documentSelector, use that instead of the
 * fieldPath
 * @param attribute
 */
DocumentValueBuilder.prototype.getSelectorPath = function(attribute){
    if (attribute.documentSelector)
    {
        return attribute.documentSelector;
    }
    return ValueBuilder.prototype.getSelectorPath.call(this, attribute);
}

DocumentValueBuilder.prototype.visit = function(attribute){
    var visitor = getValueVisitor(attribute);
    this.visitorStack.push(visitor);
    return visitor.visit(attribute, this._values, this.pathStack, this.options, this._model);
}

util.inherits(DocumentValueBuilder, ValueBuilder);


function buildValues(values, options, model, next) {
    var builder = null;
    if (options.raw) {
        builder = new RawValueBuilder();
    } else {
        builder = new DocumentValueBuilder();
    }
    builder.build(values, model, options, next);
}

module.exports = {
    buildValues: buildValues
}